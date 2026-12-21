import { until } from './helpers/requests'
import createCote from '../src'
import test from './helpers/test'
import LogSuppress from '../lib/log-suppress'
import async from 'async'
import r from 'randomstring'
import sinon from 'sinon'
import portfinder from 'portfinder'

import 'colors'

const { Publisher, Subscriber } = createCote()

LogSuppress.init(console)

test('Has no environment', t => {
  t.is(Publisher.environment, '')
  t.is(Subscriber.environment, '')
})

test.cb('Supports simple pub&sub', t => {
  t.plan(2)
  type Events = { test: (data: { args: number[] }) => void }

  const publisher = new Publisher<Events>({ name: `${t.title}: publisher` })
  const subscriber = new Subscriber<Events>({ name: `${t.title}: subscriber` })
  const subscriber2 = new Subscriber<Events>({
    name: `${t.title}: subscriber2`,
  })

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.sock.sock.on('connect', () => setTimeout(done, 100)),
    _ => publisher.publish('test', { args: [1, 2, 3] })
  )

  const tester = (done: () => void, req: { args: number[] }) => {
    t.deepEqual(req.args, [1, 2, 3])
    done()
  }

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.on('test', tester.bind(null, done)),
    _ => {
      ;[publisher, subscriber, subscriber2].forEach(c => c.close())

      t.end()
    }
  )
})

test.cb('Supports keys', t => {
  const key = r.generate()

  t.plan(2)

  const publisher = new Publisher({ name: `${t.title}: keyed publisher`, key })
  const subscriber = new Subscriber({
    name: `${t.title}: keyed subscriber`,
    key,
  })
  const subscriber2 = new Subscriber({
    name: `${t.title}: keyed subscriber2`,
    key,
  })

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.sock.sock.on('connect', () => setTimeout(done, 100)),
    _ => publisher.publish('test', { args: [1, 2, 4] })
  )

  const tester = (done: () => void, req: { args: number[] }) => {
    t.deepEqual(req.args, [1, 2, 4])
    done()
  }

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.on('test', tester.bind(null, done)),
    _ => {
      ;[publisher, subscriber, subscriber2].forEach(c => c.close())

      t.end()
    }
  )
})

test.cb('Supports namespaces', t => {
  const namespace = r.generate()

  t.plan(2)

  const publisher = new Publisher({
    name: `${t.title}: ns publisher`,
    namespace,
  })
  const subscriber = new Subscriber({
    name: `${t.title}: ns subscriber`,
    namespace,
  })
  const subscriber2 = new Subscriber({
    name: `${t.title}: ns subscriber2`,
    namespace,
  })

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.sock.sock.on('connect', () => setTimeout(done, 100)),
    _ => process.nextTick(() => publisher.publish('test', { args: [1, 2, 5] }))
  )

  const tester = (done: () => void, req: { args: number[] }) => {
    t.deepEqual(req.args, [1, 2, 5])

    done()
  }

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.on('test', tester.bind(null, done)),
    _ => {
      ;[publisher, subscriber, subscriber2].forEach(c => c.close())

      t.end()
    }
  )
})

test.cb('Supports keys & namespaces', t => {
  const key = r.generate()
  const namespace = r.generate()

  t.plan(2)

  const publisher = new Publisher({
    name: `${t.title}: kns publisher`,
    key,
    namespace,
  })
  const subscriber = new Subscriber({
    name: `${t.title}: kns subscriber`,
    key,
    namespace,
  })
  const subscriber2 = new Subscriber({
    name: `${t.title}: kns subscriber2`,
    key,
    namespace,
  })

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.sock.sock.on('connect', () => setTimeout(done, 100)),
    _ => publisher.publish('test', { args: [1, 2, 6] })
  )

  const tester = (done: () => void, req: { args: number[] }) => {
    t.deepEqual(req.args, [1, 2, 6])

    done()
  }

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.on('test', tester.bind(null, done)),
    _ => {
      // [publisher, subscriber, subscriber2].forEach((c) => c.close());

      t.end()
    }
  )
})

test.cb('Publisher throws unknown error', t => {
  t.plan(1)

  const key = r.generate()

  const originalListeners = process.listeners('uncaughtException')

  process.removeAllListeners('uncaughtException')

  process.on('uncaughtException', function (err) {
    if (err.message != 'unknown error') {
      originalListeners.forEach(l => l(err, 'uncaughtException'))

      throw err
    }

    t.pass()
    t.end()
  })

  const publisher = new Publisher({
    name: `${t.title}: error throwing publisher`,
    key,
  })
  publisher.sock.sock.on('bind', () =>
    publisher.sock.sock.server.emit('error', new Error('unknown error'))
  )
})

test.serial(
  'Does not try to reconnect twice to the same publisher',
  async t => {
    const key = r.generate()

    const subscriber = new Subscriber({
      name: `${t.title}: keyed subscriber`,
      key,
    })
    const publisher = new Publisher({
      name: `${t.title}: keyed publisher`,
      key,
    })

    const socket = subscriber.sock.sock
    await until('verified publisher', () => !!socket.socks[0]?.id)
    const peer = socket.socks[0]
    const id = peer.id!
    const discovery = subscriber.discovery
    const connect = sinon.spy(socket, 'connect')
    discovery.nodes[id].lastSeen = 0
    discovery.check()
    t.false(id in discovery.nodes)
    let added = false
    subscriber.on('cote:added', node => {
      if (node.id === id) added = true
    })
    publisher.discovery!.hello()
    await until('rediscovered publisher', () => added)
    t.is(socket.socks.length, 1)
    t.is(socket.socks[0], peer)
    t.is(peer.remotePort, publisher.advertisement.port)
    t.false(connect.called)
  }
)

test.serial.cb('Publisher reruns portfinder on EADDRINUSE error', t => {
  const key = r.generate()

  const publisher = new Publisher({ name: `${t.title}: keyed publisher`, key })

  const listener = function () {
    publisher.sock.sock.removeListener('bind', listener)
    const lookup = sinon.stub(portfinder, 'getPort')

    t.false(lookup.calledOnce)
    publisher.sock.sock.server.emit('error', { code: 'EADDRINUSE' })
    t.true(lookup.calledOnce)
    t.is(lookup.firstCall.args[0].port, publisher.advertisement.port! + 1)

    publisher.close()
    lookup.firstCall.args[1](null!, 8001)
    lookup.restore()
    t.pass()
    t.end()
  }
  publisher.sock.sock.on('bind', listener)
})

test.cb('Subscriber should log missing event listener', t => {
  t.plan(2)

  const key = r.generate()

  const publisher = new Publisher({
    name: `${t.title}: missing listener publisher`,
    key,
  })
  const subscriber = new Subscriber(
    { name: `${t.title}: missing listener subscriber`, key },
    { log: false, logUnknownEvents: true }
  )
  const subscriber2 = new Subscriber(
    { name: `${t.title}: missing listener subscriber2`, key },
    { log: false, logUnknownEvents: true }
  )

  async.each(
    [subscriber, subscriber2],
    (s, done) => s.sock.sock.on('connect', () => setTimeout(done, 100)),
    _ => publisher.publish('missing', { args: [1, 2, 3] })
  )

  async.each(
    [subscriber, subscriber2],
    (s, done) => {
      s.discovery.log = function (...args) {
        t.deepEqual(
          [
            [
              this.advertisement.name,
              '>',
              'No listeners found for event: missing'.yellow,
            ],
          ],
          args
        )
        done()
      }
    },
    _ => {
      ;[publisher, subscriber, subscriber2].forEach(c => c.close())

      t.end()
    }
  )
})

test('multiple wildcard captures precede the publication payload', t => {
  const sub = new Subscriber({ name: t.title, subscribesTo: ['*::*'] })
  const received: unknown[][] = []
  sub.on('orders', (...args) => received.push(args))
  sub.sock.onmessage()(sub.sock.sock.pack(['message::orders::paid', 42]))
  t.deepEqual(received, [['paid', 42]])
})
