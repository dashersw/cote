import matcher from '../src/components/messages'
import lifecycle from '../src/drain'
import createCote from '../src'
import test from 'ava'
import { setTimeout as delay } from 'timers/promises'
const cote = createCote({
  port: 50000 + (process.pid % 10000),
  log: false,
  helloInterval: 100,
})
const { Requester, Responder } = cote

let options: createCote.Advertisement
test.beforeEach(t => {
  options = { name: t.title, key: t.title, timeout: 3000 }
})
test.afterEach.always(async () => {
  await cote.drain({ timeout: 3000 })
})

async function until(predicate: () => unknown) {
  const end = Date.now() + 3000
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timed out waiting for ' + predicate)
    await delay(10)
  }
}

test.serial(
  'Actor creates each side only when used and accepts both send forms',
  async t => {
    const service = cote.create()
    const client = cote.create()
    t.falsy(service.responder)
    t.falsy(client.requester)
    const echo = async (req: createCote.Message) => req
    t.is(service.off('echo', echo), service)
    t.is(service.on('echo', echo), service)
    t.falsy(service.requester)
    const payload = { amount: 10 }
    t.deepEqual(await client.send('echo', payload), {
      type: 'echo',
      amount: 10,
    })
    t.deepEqual(payload, { amount: 10 })
    t.falsy(client.responder)
    t.deepEqual(await client.send({ type: 'echo', id: 2 }), {
      type: 'echo',
      id: 2,
    })
    const value = await new Promise((resolve, reject) =>
      client.send('echo', (err, result) =>
        err ? reject(err) : resolve(result)
      )
    )
    t.deepEqual(value, { type: 'echo' })
    service.close()
    client.close()
    t.true(service.responder!.closed)
    t.true(client.requester!.closed)
  }
)

test.serial(
  'one Actor can send and respond on the same key without modifying options',
  async t => {
    const config = { ...options, namespace: 'one' }
    const both = cote
      .create(config)
      .on('ping', (req, cb) => cb(null, req.value))
    const value = await new Promise((resolve, reject) =>
      both.send('ping', { value: 42 }, (err, result) =>
        err ? reject(err) : resolve(result)
      )
    )
    t.is(value, 42)
    t.is(both.responder!.advertisement.key, both.requester!.advertisement.key)
    t.deepEqual(config, { ...options, namespace: 'one' })
  }
)

test.serial(
  'A/B and B/C peers balance B independently of interleaved A and C',
  async t => {
    const left = cote
      .create(options)
      .on('A', async () => 'A')
      .on('B', async () => 'left')
    const right = cote
      .create(options)
      .on('C', async () => 'C')
      .on('B', async () => 'right')
    const client = cote.create(options)
    t.is(await client.send('A'), 'A')
    await until(() => client.requester!.routes.size === 2)
    t.is(client.requester!.sock.socks.length, 1)
    t.is(await client.send('C'), 'C')
    t.is(client.requester!.sock.socks.length, 2)
    const results = []
    for (const type of ['A', 'C', 'A', 'C']) {
      t.is(await client.send(type), type)
      results.push(await client.send('B'))
    }
    t.deepEqual(results, ['left', 'right', 'left', 'right'])
    t.deepEqual(left.responder!.advertisement.messages!.sort(), ['A', 'B'])
    t.deepEqual(right.responder!.advertisement.messages!.sort(), ['B', 'C'])
  }
)

test.serial(
  'late registration wakes queued calls without reconnecting',
  async t => {
    const client = cote.create(options)
    const service = cote.create(options).on('A', async () => 1)
    const first = client.send('B')
    await until(() => client.requester!.routes.size === 1)
    t.is(client.requester!.sock.socks.length, 0)
    const b = async () => 2
    service.on('B', b)
    t.is(await first, 2)
    const [socket] = client.requester!.sock.socks
    const next = client.send('C')
    service.on('C', async () => 3)
    t.is(await next, 3)
    t.is(client.requester!.sock.socks[0], socket)
    service.off('B', b)
    await until(() => !socket.matches!('B'))
    await t.throwsAsync(client.send('B', { __timeout: 100 }), {
      message: 'Request timed out.',
    })
    t.is(client.requester!.queued.size, 0)
    service.on('B', b)
    t.is(await client.send('B'), 2)
  }
)

test.serial(
  'once, removal, internal events and Sockend metadata stay distinct',
  async t => {
    const responder = new Responder({
      routeByType: true,
      ...options,
      respondsTo: ['public'],
    })
    const client = new Requester({ routeByType: true, ...options })
    const handler = async () => 7
    responder.on('cote:added', () => {})
    responder.on('internal', handler)
    responder.once('one', handler)
    t.deepEqual(responder.advertisement.messages!.sort(), ['internal', 'one'])
    t.deepEqual(responder.advertisement.respondsTo, ['public'])
    t.is(await client.send({ type: 'one' }), 7)
    t.deepEqual(responder.advertisement.messages, ['internal'])
    responder.removeListener('internal', handler)
    t.deepEqual(responder.advertisement.messages, [])
    responder.on('a', handler)
    responder.on('b', handler)
    responder.removeAllListeners('a')
    t.deepEqual(responder.advertisement.messages, ['b'])
    responder.removeAllListeners()
    t.deepEqual(responder.advertisement.messages, [])
  }
)

test.serial(
  'handler removed after selection reroutes before execution',
  async t => {
    const client = new Requester({ routeByType: true, ...options })
    const service = new Responder({ routeByType: true, ...options })
    const old = async () => 'old'
    service.on('job', old)
    t.is(await client.send({ type: 'job' }), 'old')
    const second = new Responder({ routeByType: true, ...options })
    second.on('job', async () => 'new')
    await until(() => client.sock.socks.filter(peer => peer.id).length === 2)
    // Remove and send within one turn, before the next discovery packet.
    service.off('job', old)
    t.is(await client.send({ type: 'job' }), 'new')
    t.is(client.pending, 0)
  }
)

test.serial(
  'wildcards respect namespace segments and trailing patterns',
  async t => {
    const client = cote.create(options)
    cote
      .create(options)
      .on('pay::*', async req => req.type)
      .on('log::**::end', async () => 'end')
    t.is(await client.send('pay::charge'), 'pay::charge')
    t.is(await client.send('log::a::b::end'), 'end')
    t.is(await client.send('log::end'), 'end')
    await t.throwsAsync(client.send('pay::charge::now', { __timeout: 100 }))
    await t.throwsAsync(client.send('log::other', { __timeout: 100 }))
  }
)

test.serial('legacy peers are a fallback only for unknown types', async t => {
  const legacy = new Responder({ ...options })
  legacy.on('A', async () => 'legacy')
  legacy.on('B', async () => 'legacy')
  const known = new Responder({ routeByType: true, ...options })
  known.on('A', async () => 'known')
  const client = new Requester({ routeByType: true, ...options })
  await until(() => client.sock.socks.filter(peer => peer.id).length === 2)
  for (let i = 0; i < 4; i++) t.is(await client.send({ type: 'A' }), 'known')
  t.is(await client.send({ type: 'B' }), 'legacy')
})

for (const Client of [
  Requester,
  cote.PendingBalancedRequester,
  cote.TimeBalancedRequester,
]) {
  test.serial(
    Client.name + ' intersects type and subset before balancing',
    async t => {
      const client = new Client({ routeByType: true, ...options })
      const wrong = new Responder({
        routeByType: true,
        ...options,
        subset: 'east',
      })
      wrong.on('other', async () => 'wrong type')
      const west = new Responder({
        routeByType: true,
        ...options,
        subset: 'west',
      })
      west.on('job', async () => 'west')
      const east = new Responder({
        routeByType: true,
        ...options,
        subset: 'east',
      })
      east.on('job', async () => 'east')
      await until(() => client.sock.socks.filter(peer => peer.id).length === 3)
      for (let i = 0; i < 3; i++)
        t.is(await client.send({ type: 'job', __subset: 'east' }), 'east')
      t.is(await client.send({ type: 'job', __subset: 'west' }), 'west')
      await t.throwsAsync(
        client.send({ type: 'other', __subset: 'west', __timeout: 100 })
      )
    }
  )
}

test.serial(
  'concurrent sends share the connection attempt to a legacy subset',
  async t => {
    const client = new Requester({ routeByType: true, ...options, lazy: true })
    const service = new Responder({ ...options, subset: 'east' })
    service.on('A', async req => Object.keys(req))
    service.on('B', async req => req.type)
    await until(() => client.routes.size === 1)
    t.deepEqual(
      await Promise.all(
        ['A', 'B', 'B'].map(type => client.send({ type, __subset: 'east' }))
      ),
      [['type'], 'B', 'B']
    )
    t.is(client.sock.socks.length, 1)
    t.is(client.demand.size, 0)
  }
)

test.serial(
  'drain waits for an active Actor handler and closes both sides',
  async t => {
    const both = cote.create(options)
    let release!: (n: number) => void
    both.on(
      'work',
      () =>
        new Promise(resolve => {
          release = resolve
        })
    )
    const work = both.send('work')
    await until(() => release)
    const draining = cote.drain()
    t.true(both.responder!.draining)
    release(42)
    t.is(await work, 42)
    await draining
    t.true(both.responder!.closed)
    t.true(both.requester!.closed)
    await t.throwsAsync(both.send('work'), { code: 'COTE_DRAINING' })
  }
)

test.serial(
  'the callable export shares one lazy endpoint and resets after drain',
  async t => {
    const { components } = lifecycle
    const handler = async ({ a, b }: { a: number; b: number }) => a + b
    t.is(createCote, cote)
    t.is(Reflect.get(cote, 'Actor'), undefined)
    t.is(cote.create().constructor.name, 'Actor')
    t.is(cote.off('sum', handler), cote)
    t.is(components.size, 0)
    t.is(cote.on('sum', handler), cote)
    t.is(components.size, 1)
    t.is(await cote.send('sum', { a: 2, b: 3, __timeout: 3000 }), 5)
    t.is(components.size, 2)
    t.is(cote.off('sum', handler), cote)
    await t.throwsAsync(cote.send({ type: 'sum', __timeout: 100 }), {
      message: 'Request timed out.',
    })
    await cote.drain()
    t.is(components.size, 0)
    const pending = cote.send('sum', { a: 3, b: 4, __timeout: 3000 })
    cote.on('sum', handler)
    t.is(await pending, 7)
  }
)

test.serial(
  'factory instances respect the global environment, key and namespace',
  async t => {
    const config = {
      environment: 'shop',
      port: 50000 + (process.pid % 10000),
      log: false,
      helloInterval: 100,
    }
    t.is(cote(config), cote)
    const scoped = { ...options, namespace: 'checkout' }
    const client = cote.create(scoped, { helloInterval: 150 })
    cote.create({ ...scoped, key: 'other' }).on('otherKey', async () => 0)
    cote
      .create({ ...scoped, namespace: 'other' })
      .on('otherNamespace', async () => 0)
    cote.create(scoped).on('same', async () => 1)
    t.is(await client.send('same'), 1)
    t.is(client.requester!.advertisement.key, 'shop:$$' + options.key)
    t.is(client.requester!.discoveryOptions.helloInterval, 150)
    for (const type of ['otherKey', 'otherNamespace']) {
      await t.throwsAsync(client.send(type, { __timeout: 200 }), {
        message: 'Request timed out.',
      })
    }
    t.is(client.requester!.routes.size, 1)
  }
)

test.serial(
  'closed factory instances cannot create the unused side',
  async t => {
    const client = cote.create(options)
    client.close()
    t.throws(() => client.on('late', () => {}), {
      message: 'Instance is closed.',
    })
    const err = await new Promise<Error | null>(resolve =>
      client.send('late', resolve)
    )
    t.is((err as NodeJS.ErrnoException).code, 'COTE_DRAINING')
    t.falsy(client.requester)
    t.falsy(client.responder)
  }
)

test.serial(
  'standalone components preserve shared round robin and application metadata',
  async t => {
    const client = new Requester({ ...options, lazy: true })
    for (const name of ['left', 'right']) {
      const service = new Responder({ ...options, messages: ['custom'] })
      for (const type of ['A', 'B']) {
        t.is(
          service.on(type, async req => [name, req.__coteRoute]),
          undefined
        )
      }
      t.deepEqual(service.advertisement.messages, ['custom'])
    }
    await until(() => client.sock.socks.filter(peer => peer.id).length === 2)
    const results = []
    for (const type of ['A', 'B', 'A', 'B']) {
      const [name, value] = await client.send({ type, __coteRoute: 'app' })
      t.is(value, 'app')
      results.push(name)
    }
    t.not(results[0], results[1])
    t.deepEqual(results.slice(0, 2), results.slice(2))
  }
)

test.serial(
  'live discovery repairs dropped connections without replaying accepted calls',
  async t => {
    const rep = new Responder({ ...options, routeByType: true })
    let calls = 0
    rep.on('ping', async () => ++calls)
    const req = new Requester({ ...options })
    const routed = new Requester({ ...options, routeByType: true })
    const pub = new cote.Publisher({ ...options })
    const sub = new cote.Subscriber({ ...options })
    const events: string[] = []
    sub.on('tick', value => events.push(value))
    t.is(await req.send({ type: 'ping' }), 1)
    t.is(await routed.send({ type: 'ping' }), 2)
    const sockets = [req.sock, routed.sock, sub.sock.sock]
    await until(() => sockets.every(s => s.socks[0]?.id))
    const old = sockets.map(s => s.socks[0])
    for (const peer of old) peer.destroy()
    await until(() =>
      sockets.every(
        (s, i) =>
          s.socks.length === 1 &&
          s.socks[0] !== old[i] &&
          s.socks[0].id === old[i].id
      )
    )
    t.is(await req.send({ type: 'ping' }), 3)
    t.is(await routed.send({ type: 'ping' }), 4)
    pub.publish('tick', 'after')
    await until(() => events.length > 0)
    t.deepEqual(events, ['after'])
  }
)

test.serial(
  'regression wildcard routing agrees with responder listeners',
  t => {
    for (const [pattern, type] of [
      ['**::a::*', 'a::a::a::b'],
      ['a::**::*', 'a'],
      ['a::*', 'error'],
    ]) {
      const rep = new Responder({ ...options })
      rep.on(pattern, () => {})
      t.is(matcher([pattern])!(type), !!rep.listeners(type).length)
    }
  }
)
test.serial(
  'regression synchronous handler failures complete the request',
  async t => {
    const rep = new Responder({ ...options })
    rep.on('sync', () => {
      throw new Error('sync failure')
    })
    const client = new Requester({ ...options })
    await t.throwsAsync(client.send({ type: 'sync' }), {
      message: 'sync failure',
    })
    t.is(rep.pending, 0)
    rep.on('late', (_, reply) => {
      reply(1)
      throw new Error('late')
    })
    t.throws(() => rep.receive({ type: 'late' }, (_, finish) => finish(true)), {
      message: 'late',
    })
  }
)
test.serial('regression queued calls reconnect while draining', async t => {
  const opts = { ...options, routeByType: true }
  const rep = new Responder({ ...opts }),
    q = new Requester({ ...opts })
  rep.on('ping', async () => 42)
  t.is(await q.send({ type: 'ping' }), 42)
  const peer = q.sock.socks[0]
  await new Promise<void>(ok => {
    peer.once('close', () => ok())
    peer.destroy()
  })
  const pending = q.send({ type: 'ping', __timeout: 1500 })
  t.is(q.queued.size, 1)
  q.beginDrain()
  t.is(await pending, 42)
})
