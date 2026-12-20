import createCote from '../src'
import test from './helpers/test'
import LogSuppress from '../lib/log-suppress'
import async from 'async'
import r from 'randomstring'

const environment = r.generate()
const { Publisher, Subscriber } = createCote({ environment })

LogSuppress.init(console)

// A client-side connect can fire before the publisher accepts both peers.
function publishWhenReady(publisher: createCote.Publisher, args: number[]) {
  const socket = publisher.sock.sock
  socket.on('connect', function ready() {
    if (socket.socks.length < 2) return
    socket.removeListener('connect', ready)
    publisher.publish('test', { args })
  })
}

test('Supports environment', t => {
  t.is(Publisher.environment, `${environment}:`)
  t.is(Subscriber.environment, `${environment}:`)
})

test.cb('Supports simple pub&sub with env', t => {
  t.plan(2)

  const publisher = new Publisher({ name: `${t.title}: publisher` })
  const subscriber = new Subscriber({ name: `${t.title}: subscriber` })
  const subscriber2 = new Subscriber({ name: `${t.title}: subscriber2` })

  publishWhenReady(publisher, [1, 2, 3])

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

test.cb('Supports keys with env', t => {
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

  publishWhenReady(publisher, [1, 2, 4])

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

test.cb('Supports namespaces with env', t => {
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

  publishWhenReady(publisher, [1, 2, 5])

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

test.cb('Supports keys & namespaces with env', t => {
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

  publishWhenReady(publisher, [1, 2, 6])

  const tester = (done: () => void, req: { args: number[] }) => {
    t.deepEqual(req.args, [1, 2, 6])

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
