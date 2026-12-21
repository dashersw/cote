import lifecycle from '../src/drain'
import test from 'ava'
import cote from '../src'
import { Server } from 'socket.io'
import { io } from 'socket.io-client'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { until } from './helpers/requests'

cote({ log: false, helloInterval: 100, port: 41000 + (process.pid % 10000) })
test.afterEach.always(async () => {
  await cote.drain()
})

test.serial(
  'default actor shares event transport, unsubscribes and restarts after drain',
  async t => {
    const seen: number[] = []
    const handler = (n: number) => seen.push(n)
    t.is(cote.unsubscribe('tick', handler).subscribe('tick', handler), cote)
    t.false('publisher' in cote)
    const current = () =>
      [...lifecycle.components].find(c => c instanceof cote.Publisher)
    t.is(current(), undefined)
    cote.publish('warmup')
    const output = current()!
    await until('default subscriber', () => output.sock.sock.socks.length === 1)
    cote.publish('tick', 1)
    await until('first event', () => seen.length === 1)
    cote.unsubscribe('tick', handler).subscribe('done', handler)
    cote.publish('tick', 2)
    cote.publish('done', 3)
    await until('last event', () => seen.includes(3))
    t.deepEqual(seen, [1, 3])
    await cote.drain()
    t.true(output.closed)
    t.is(current(), undefined)
    cote.subscribe('tick', handler)
    cote.publish('warmup')
    const replacement = current()!
    t.not(replacement, output)
    await until(
      'replacement subscriber',
      () => replacement.sock.sock.socks.length === 1
    )
    cote.publish('tick', 4)
    await until('event after drain', () => seen.includes(4))
    t.deepEqual(seen, [1, 3, 4])
  }
)

test.serial(
  'two subscribers each receive identical events from both matching publishers out of four',
  async t => {
    type Events = {
      paid: (payment: { orderId: string }) => void
      done: (source: string) => void
    }
    const scope = { key: 'shop', namespace: 'billing' }
    const publishers = [
      { ...scope, name: 'Checkout' },
      { ...scope, name: 'Renewals' },
      { ...scope, name: 'Inventory', namespace: 'stock' },
      { ...scope, name: 'Sandbox', key: 'test' },
    ].map(options => new cote.Publisher<Events>(options))
    const readers = ['Receipts', 'Ledger'].map(name => {
      const sub = new cote.Subscriber<Events>({ ...scope, name })
      const orders: string[] = []
      const done = new Set<string>()
      sub.on('paid', ({ orderId }) => orders.push(orderId))
      sub.on('done', source => done.add(source))
      return { sub, orders, done }
    })

    await until('both subscribers discover all four publishers', () =>
      readers.every(({ sub }) =>
        publishers.every(
          p => p.discovery && sub.discovery.nodes[p.discovery.me.id]
        )
      )
    )
    const matching = publishers.slice(0, 2)
    const ids = matching.map(p => p.discovery!.me.id).sort()
    await until('both matching publishers identified on each subscriber', () =>
      readers.every(({ sub }) =>
        ids.every(id => sub.sock.sock.socks.some(peer => peer.id === id))
      )
    )
    for (const { sub } of readers)
      t.deepEqual(sub.sock.sock.socks.map(peer => peer.id).sort(), ids)

    for (const publisher of publishers.slice(2)) {
      const source = publisher.advertisement.name
      publisher.publish('paid', { orderId: source })
      publisher.publish('done', source)
    }

    // Check each identical payment before allowing the next publisher to send.
    const expected: string[] = []
    for (const publisher of matching) {
      const source = publisher.advertisement.name
      publisher.publish('paid', { orderId: 'A42' })
      publisher.publish('done', source)
      expected.push(source)
      await until(source + ' delivered to both subscribers', () =>
        readers.every(({ done }) => done.has(source))
      )
      for (const { orders, done } of readers) {
        t.deepEqual([...done], expected)
        t.deepEqual(
          orders,
          expected.map(() => 'A42')
        )
      }
    }
  }
)

test.serial(
  'standalone publishers and subscribers interoperate in both directions',
  async t => {
    const options = { name: 'billing', key: 'shop', namespace: 'billing' }
    const actor = cote.create(options)
    const pub = new cote.Publisher({ ...options })
    const sub = new cote.Subscriber({ ...options })
    const seen: number[] = []
    const handler = (n: number) => seen.push(n)
    actor
      .unsubscribe('paid', handler)
      .subscribe('paid', handler)
      .subscribe('done', handler)
    sub.on('paid', handler)
    const output = actor.publisher
    await until('all subscriptions', () =>
      [pub, output].every(p => p.sock.sock.socks.length === 2)
    )
    pub.publish('paid', 1)
    await until('actor delivery', () => seen.length === 2)
    actor.unsubscribe('paid', handler)
    actor.publish('paid', 2)
    actor.publish('done', 3)
    await until('both directions', () => seen.length >= 4)
    t.deepEqual(seen.sort(), [1, 1, 2, 3])
    actor.close()
    t.true(actor.subscriber!.closed)
    t.true(output.closed)
    t.throws(() => actor.publish('paid', 0))
    t.throws(() => actor.subscribe('paid', handler))
  }
)

test.serial(
  'Socket.IO forwards actor requests and public events and detaches on close',
  async t => {
    const http = createServer()
    const server = new Server(http)
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address() as import('node:net').AddressInfo
    const client = io('http://127.0.0.1:' + address.port + '/billing')
    t.teardown(async () => {
      client.close()
      await server.close()
    })
    const ns = server.of('/billing')
    await new Promise<void>(resolve => client.once('connect', resolve))
    const socket = [...ns.sockets.values()][0]
    const options = { key: 'shop', namespace: 'billing' }
    const actor = cote.create({
      ...options,
      respondsTo: ['sum'],
      broadcasts: ['paid'],
    })
    const gateway = cote.create(options)
    const bridge = gateway.sockend(server)
    t.is(gateway.sockend(server), bridge)
    t.throws(() => gateway.sockend(new Server()))
    actor.on('sum', ({ a, b }, reply) => reply(a + b))
    const output = actor.publisher
    const other = cote.create({
      key: 'shop',
      namespace: 'other',
      respondsTo: ['sum'],
      broadcasts: ['paid'],
    })
    other.on('sum', async () => 42)
    void other.publisher
    const hidden = cote.create({ ...options, broadcasts: [] })
    const privateOutput = hidden.publisher
    const unrestricted = cote.create(options)
    const unrestrictedOutput = unrestricted.publisher
    await until(
      'bridge handlers',
      () =>
        socket.listeners('sum').length === 1 &&
        output.sock.sock.socks.length === 1 &&
        unrestrictedOutput.sock.sock.socks.length === 1
    )
    const notice = new Promise(resolve => client.once('notice', resolve))
    unrestricted.publish('notice', 42)
    t.is(await notice, 42)
    t.is(privateOutput.sock.sock.socks.length, 0)
    t.is(await client.timeout(4000).emitWithAck('sum', { a: 2, b: 5 }), 7)
    const paid = new Promise(resolve => client.once('paid', resolve))
    actor.publish('paid', { id: 4 })
    t.deepEqual(await paid, { id: 4 })
    const second = cote.create({
      ...options,
      respondsTo: ['tax'],
      broadcasts: ['taxed'],
    })
    second.on('tax', (_, reply) => reply(9)).on('sum', (_, reply) => reply(-1))
    const secondOutput = second.publisher
    await until(
      'additional exposures',
      () =>
        socket.listeners('tax').length === 1 &&
        secondOutput.sock.sock.socks.length === 1
    )
    t.is(await client.timeout(4000).emitWithAck('tax', {}), 9)
    for (let i = 0; i < 3; i++)
      t.is(await client.timeout(4000).emitWithAck('sum', { a: 2, b: 5 }), 7)
    const events: string[] = []
    client.onAny(event => events.push(event))
    const taxed = new Promise(resolve => client.once('taxed', resolve))
    second.publish('paid', { id: 5 })
    second.publish('taxed', { id: 6 })
    t.deepEqual(await taxed, { id: 6 })
    t.deepEqual(events, ['taxed'])
    gateway.close()
    t.true(bridge.closed)
    t.is(socket.listeners('sum').length, 0)
    t.true(client.connected)
    t.throws(() => gateway.sockend(server))
    t.true(cote.sockend(server) instanceof cote.Sockend)
    await cote.drain()
  }
)

test.serial(
  'unsubscribe distinguishes local topics that start with the namespace',
  async t => {
    const scope = { key: t.title, namespace: 'billing' }
    const source = cote.create(scope)
    const sink = cote.create(scope, { logUnknownEvents: false })
    const seen: string[] = []
    const record = (value: string) => seen.push(value)
    sink
      .subscribe('paid', record)
      .subscribe('billing::paid', record)
      .subscribe('done', record)
    const publisher = source.publisher
    await until(
      'subscriber connected',
      () => publisher.sock.sock.socks.length === 1
    )
    sink.unsubscribe('billing::paid', record)
    source.publish('paid', 'short')
    source.publish('billing::paid', 'long')
    source.publish('done', 'first')
    await until('first batch', () => seen.includes('first'))
    t.deepEqual(seen, ['short', 'first'])

    sink.subscribe('billing::paid', record).unsubscribe('paid', record)
    source.publish('paid', 'short')
    source.publish('billing::paid', 'long')
    source.publish('done', 'second')
    await until('second batch', () => seen.includes('second'))
    t.deepEqual(seen, ['short', 'first', 'long', 'second'])
  }
)

test.serial(
  'release regression closing only the bridge keeps the actor usable',
  async t => {
    const actor = cote.create({ key: t.title, timeout: 3000 })
    actor.on('ping', async () => 42)
    const first = actor.sockend(new Server())
    first.close()
    t.false(actor.closed)
    t.is(await actor.send('ping'), 42)
    const replacement = actor.sockend(new Server())
    t.not(first, replacement)
    actor.close()
    t.true(replacement.closed)
    t.true(actor.responder!.closed)
  }
)

test.serial(
  'release regression default handlers remain removable after bridge close',
  t => {
    const handler = async () => 42
    cote.on('ping', handler).subscribe('tick', handler)
    const service = [...lifecycle.components].find(
      c => c instanceof cote.Responder
    )!
    const subscriber = [...lifecycle.components].find(
      c => c instanceof cote.Subscriber
    )!
    t.is(service.listeners('ping').length, 1)
    t.is(subscriber.listeners('tick').length, 1)
    cote.sockend(new Server()).close()
    cote.subscribe('other', handler)
    cote.off('ping', handler)
    cote.unsubscribe('tick', handler)
    t.is(service.listeners('ping').length, 0)
    t.is(subscriber.listeners('tick').length, 0)
  }
)

test.serial(
  'release regression publications before bind validate and snapshot before queueing',
  async t => {
    const { publicationEncoder } = await import('../src/components/framing.js')
    const pub = new cote.Publisher({ name: 'publisher', key: t.title })
    pub.sock.sock.pack = publicationEncoder(1024)
    t.throws(() => pub.publish('tick', 'x'.repeat(1024)), {
      instanceOf: RangeError,
    })
    const data = { value: 'small' }
    pub.publish('tick', data)
    data.value = 'x'.repeat(1024)
    const bytes = Buffer.from([1, 2, 3])
    pub.publish('tick', bytes)
    bytes.fill(0)
    pub.publish('tick', 'plain')
    pub.publish('tick', undefined)
    const seen: unknown[] = []
    const sub = new cote.Subscriber({ name: 'subscriber', key: t.title })
    sub.on('tick', value => seen.push(value))
    await until('queued publications', () => seen.length >= 4)
    t.deepEqual(seen, [
      { value: 'small' },
      Buffer.from([1, 2, 3]),
      'plain',
      null,
    ])
  }
)

test.serial(
  'release regression bridge-only actor stays closed after drain',
  async t => {
    const actor = cote.create()
    actor.sockend(new Server())
    await cote.drain()
    t.true(actor.closed)
  }
)

test.serial(
  'endpoint regression Actor forwards the same broadcasts as Publisher',
  t => {
    for (const options of [
      {},
      { broadcasts: undefined },
      { broadcasts: [] },
      { broadcasts: ['paid'] },
    ]) {
      const actor = cote.create(options)
      const pub = new cote.Publisher({ name: 'standalone', ...options })
      t.deepEqual(
        actor.publisher.advertisement.broadcasts,
        pub.advertisement.broadcasts
      )
    }
  }
)

test.serial(
  'endpoint regression closing pub/sub leaves other Actor roles usable',
  async t => {
    const actor = cote.create({ key: t.title, timeout: 3000 })
    actor.on('ping', async () => 42).subscribe('tick', () => {})
    const first = actor.publisher
    first.close()
    t.false(actor.closed)
    t.not(actor.publisher, first)
    const sub = actor.subscriber!
    sub.close()
    t.false(actor.closed)
    actor.subscribe('tick', () => {})
    t.not(actor.subscriber, sub)
    t.is(await actor.send('ping'), 42)
  }
)

test.serial('endpoint regression drain retires single-role Actors', async t => {
  const source = cote.create()
  void source.publisher
  const sink = cote.create().subscribe('tick', () => {})
  await cote.drain()
  t.true(source.closed)
  t.true(sink.closed)
})

test.serial(
  'endpoint regression closing Sockend during connection skips pending attach',
  async t => {
    const server = new Server(0)
    t.teardown(async () => {
      await server.close()
    })
    const ns = server.of('/')
    const actor = cote.create({ key: t.title, respondsTo: ['ping'] })
    actor.on('ping', async () => 42)
    let failure: unknown
    ns.on('connection', () => {
      try {
        bridge.close()
      } catch (error) {
        failure = error
      }
    })
    const bridge = actor.sockend(server)
    await until(
      'bridge listener',
      () => ns.listeners('connection').length === 2
    )
    const port = (server.httpServer.address() as import('node:net').AddressInfo)
      .port
    const client = io('http://127.0.0.1:' + port)
    t.teardown(() => {
      client.close()
    })
    await new Promise<void>(resolve => client.once('connect', resolve))
    t.is(failure, undefined)
    t.is([...ns.sockets.values()][0].listeners('ping').length, 0)
  }
)
