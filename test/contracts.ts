import test from 'ava'
import cote from '../src'
import { setTimeout as delay } from 'node:timers/promises'

interface Jobs {
  run: (data: { id: number }) => { worker: string; id: number }
  ping: () => string
}

cote({ log: false, port: 52000 + (process.pid % 10000), helloInterval: 100 })
test.afterEach.always(async () => {
  await cote.drain({ timeout: 3000 })
})

for (const Client of [
  cote.Requester,
  cote.PendingBalancedRequester,
  cote.TimeBalancedRequester,
]) {
  test.serial(
    Client.name + ' uses the same contract for promises and callbacks',
    async t => {
      const scope = { key: t.title, routeByType: true }
      const service = new cote.Responder<Jobs>({ ...scope, name: 'worker' })
      service.on('run', async ({ id }) => ({ id, worker: 'first' }))
      service.on('ping', ({ type }, reply) => reply(null, type))
      const client = new Client<Jobs>({
        ...scope,
        name: 'caller',
        timeout: 3000,
      })
      const result = await client.send({ type: 'run', id: 42 })
      t.is(result.id, 42)
      t.is(result.worker, 'first')
      const pong = await new Promise<string>((resolve, reject) => {
        client.send({ type: 'ping' }, (err, value) =>
          err ? reject(err) : resolve(value.toUpperCase())
        )
      })
      t.is(pong, 'PING')
    }
  )
}

test.serial(
  'PendingBalancedRequester sends the next job to the idle peer',
  async t => {
    const scope = { key: t.title, routeByType: true }
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    for (const name of ['left', 'right']) {
      const service = new cote.Responder<Jobs>({ ...scope, name })
      service.on('run', async ({ id }) => {
        if (id === 1) await gate
        return { id, worker: name }
      })
    }
    const client = new cote.PendingBalancedRequester<Jobs>({
      ...scope,
      name: 'caller',
      timeout: 3000,
    })
    const deadline = Date.now() + 3000
    while (client.sock.socks.filter(peer => peer.matches?.('run')).length < 2) {
      if (Date.now() > deadline)
        throw new Error('Both workers must be connected')
      await delay(10)
    }
    const first = client.send({ type: 'run', id: 1 })
    try {
      const second = await client.send({ type: 'run', id: 2 })
      release()
      t.is(second.id, 2)
      t.not((await first).worker, second.worker)
    } finally {
      release()
    }
  }
)

test.serial(
  'balanced callbacks expose the selected peer and timing when available',
  async t => {
    const scope = { key: t.title, routeByType: true }
    const service = new cote.Responder<Jobs>({ ...scope, name: 'worker' })
    service.on('ping', async () => 'pong')
    const pending = new cote.PendingBalancedRequester<Jobs>({
      ...scope,
      name: 'pending',
      timeout: 3000,
    })
    const timed = new cote.TimeBalancedRequester<Jobs>({
      ...scope,
      name: 'timed',
      timeout: 3000,
    })
    // Warm up the connection so the next request can be dispatched synchronously.
    await pending.send({ type: 'ping' })
    await new Promise<void>((resolve, reject) => {
      const id = pending.send({ type: 'ping' }, (err, value) => {
        if (err) return reject(err)
        t.is(value, 'pong')
        resolve()
      })
      t.truthy(id)
      t.is(id, pending.sock.socks[0].uuid)
    })
    await new Promise<void>((resolve, reject) => {
      timed.send({ type: 'ping' }, (err, value, timing) => {
        if (err) return reject(err)
        t.is(value, 'pong')
        t.is(typeof timing?.averageTime, 'number')
        resolve()
      })
    })
  }
)

test.serial(
  'optional data may be omitted without losing the operation name',
  async t => {
    const actor = cote.create<{ lookup: (data?: { id: number }) => string }>({
      key: t.title,
      timeout: 3000,
    })
    actor.on('lookup', async req => req.type + ':' + (req.id ?? 'none'))
    t.is(await actor.send('lookup'), 'lookup:none')
    t.is(await actor.send('lookup', { id: 7 }), 'lookup:7')
  }
)

test.serial('a timed out callback has no success value', async t => {
  const actor = cote.create<Jobs>({ key: t.title, timeout: 40 })
  await new Promise<void>(resolve => {
    actor.send('ping', (error, value) => {
      t.is(error?.message, 'Request timed out.')
      t.is(value, undefined)
      resolve()
    })
  })
})

test.serial(
  'default responders forward async once replies and many rejections',
  async t => {
    const service = new cote.Responder<Jobs>({ name: 'worker', key: t.title })
    const client = new cote.Requester<Jobs>({
      name: 'caller',
      key: t.title,
      timeout: 3000,
    })
    service.once('ping', async () => 'pong')
    t.is(await client.send({ type: 'ping' }), 'pong')
    t.is(service.listeners('ping').length, 0)
    service.many('ping', 2, async () => {
      throw 'rejected'
    })
    for (let i = 0; i < 2; i++) {
      const result = await client.send({ type: 'ping' }).catch(error => error)
      t.is(result, 'rejected')
    }
    t.is(service.listeners('ping').length, 0)
    t.is(service.pending, 0)
  }
)

test.serial(
  'namespaced subscribers register and remove listeners on the same topic',
  t => {
    const sub = new cote.Subscriber<{ tick: (n: number) => void }>(
      {
        name: 'sink',
        namespace: 'jobs',
        subscribesTo: ['tick'],
        key: t.title,
      },
      { logUnknownEvents: false }
    )
    const values: number[] = []
    const record = (value: number) => values.push(value)
    const receive = sub.sock.onmessage()
    const emit = (n: number) =>
      receive(sub.sock.sock.pack(['message::jobs::tick', n]))
    sub.on('tick', record)
    emit(1)
    sub.off('tick', record)
    emit(2)
    sub.once('tick', record)
    emit(3)
    emit(4)
    sub.many('tick', 2, record)
    emit(5)
    emit(6)
    emit(7)
    sub.addListener('tick', record)
    sub.removeListener('tick', record)
    emit(8)
    sub.prependListener('tick', record)
    sub.removeAllListeners('tick')
    emit(9)
    sub.on('tick', record)
    sub.removeAllListeners()
    emit(10)
    t.deepEqual(values, [1, 3, 5, 6])
    let added = false
    sub.once('cote:added', () => {
      added = true
    })
    sub.emit('cote:added', {})
    t.true(added)
  }
)

test.serial(
  'time-balanced callbacks distinguish remote failure metadata from local timeout',
  async t => {
    const scope = { key: t.title }
    const service = new cote.Responder<Jobs>({ ...scope, name: 'worker' })
    service.once('ping', async () => {
      throw 'rejected'
    })
    const client = new cote.TimeBalancedRequester<Jobs>({
      ...scope,
      name: 'caller',
      timeout: 3000,
    })
    await new Promise<void>(resolve => {
      client.send({ type: 'ping' }, (error, value, timing) => {
        t.truthy(error)
        if (error) t.is(typeof value?.averageTime, 'number')
        t.is(timing, undefined)
        resolve()
      })
    })
    const isolated = new cote.TimeBalancedRequester<Jobs>({
      key: t.title + '-isolated',
      name: 'isolated',
      timeout: 40,
    })
    await new Promise<void>(resolve => {
      isolated.send({ type: 'ping' }, (error, value, timing) => {
        t.is(error?.message, 'Request timed out.')
        t.is(value, undefined)
        t.is(timing, undefined)
        resolve()
      })
    })
  }
)

test.serial(
  'legacy array event names and string monitor ports remain usable',
  async t => {
    const monitor = new cote.Monitor(
      { name: 'monitor', port: '0' },
      { disableScreen: true }
    )
    t.is(monitor.advertisement.port, 0)
    const sub = new cote.Subscriber({ name: 'subscriber', namespace: 'ns' })
    let seen = 0
    sub.on<number>(['order', 'created'], value => {
      seen = value
    })
    sub.emit('ns::order::created', 42)
    t.is(seen, 42)
    const worker = new cote.Responder({ name: 'worker', key: t.title })
    worker.on<{ type: string; id: number }>(
      ['order', 'created'],
      async ({ id }) => id
    )
    const caller = new cote.Requester({
      name: 'client',
      key: t.title,
      timeout: 3000,
    })
    t.is(await caller.send({ type: 'order::created', id: 42 }), 42)
  }
)

test.serial(
  'legacy topic prefixes stay distinct from subscriber namespaces',
  t => {
    const topics = ['orders::created', 'cote:custom', 'created']
    const sub = new cote.Subscriber(
      { name: 'events', namespace: 'orders', subscribesTo: topics },
      { logUnknownEvents: false }
    )
    const seen: string[] = []
    const receive = sub.sock.onmessage()
    const send = (topic: string) =>
      receive(sub.sock.sock.pack(['message::orders::' + topic, {}]))
    for (const topic of topics) {
      const handler = () => seen.push(topic)
      sub.on(topic, handler)
      send(topic)
      sub.off(topic, handler)
      send(topic)
    }
    t.deepEqual(seen, topics)
    const handle = sub.prependListener('created', () => seen.push('leaked'), {
      objectify: true,
    })
    if ('emitter' in handle) handle.off()
    else t.fail('expected a listener handle')
    send('created')
    t.deepEqual(seen, topics)
  }
)

test.serial(
  'release regression default responder listener receivers',
  async t => {
    const service = new cote.Responder<Jobs>({ name: 'worker', key: t.title })
    const client = new cote.Requester<Jobs>({
      name: 'client',
      key: t.title,
      timeout: 3000,
    })
    function check(this: unknown) {
      return Promise.resolve(this === service ? 'worker' : 'wrong receiver')
    }
    service.once('ping', check)
    t.is(await client.send({ type: 'ping' }), 'worker')
    service.many('ping', 2, check)
    for (let i = 0; i < 2; i++)
      t.is(await client.send({ type: 'ping' }), 'worker')
    service.prependListener('ping', check)
    t.is(await client.send({ type: 'ping' }), 'worker')
  }
)

for (const routeByType of [false, true])
  test.serial(
    'release regression preserves unbound handlers with routeByType=' +
      routeByType,
    async t => {
      const service = new cote.Responder<Jobs>({
        name: 'worker',
        key: t.title,
        routeByType,
      })
      const client = new cote.Requester<Jobs>({
        name: 'caller',
        key: t.title,
        timeout: 3000,
        routeByType,
      })
      function check(this: unknown) {
        return Promise.resolve(this === undefined ? 'unbound' : 'bound')
      }
      service.on('ping', check)
      t.is(await client.send({ type: 'ping' }), 'unbound')
      service.off('ping', check)
      t.is(service.listeners('ping').length, 0)
      if (routeByType) {
        // EventEmitter2's non-strict once wrapper forwards globalThis when
        // invoked unbound, as in both 1.3.0 and 2.0.1.
        service.once('ping', async function (this: unknown) {
          return this === globalThis ? 'global' : 'other'
        })
        t.is(await client.send({ type: 'ping' }), 'global')
      }
    }
  )
