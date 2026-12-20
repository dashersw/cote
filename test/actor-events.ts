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
    const output = cote.publisher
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
    t.not(cote.publisher, output)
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
    const hidden = cote.create(options)
    void hidden.publisher
    await until(
      'bridge handlers',
      () =>
        socket.listeners('sum').length === 1 &&
        output.sock.sock.socks.length === 1
    )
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
