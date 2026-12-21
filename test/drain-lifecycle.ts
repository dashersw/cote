import type { PeerNode } from '../src/components/discovery'
import makePeer from './helpers/peer'
import type { Peer, PubSocket } from '../src/transport'
import createCote from '../src'
import test from 'ava'
import Component from '../src/components/component'
import sinon from 'sinon'
import portfinder from 'portfinder'
import { EventEmitter } from 'events'
import { Writable } from 'stream'
const cote = createCote({
  log: false,
  port: 40000 + (process.pid % 10000),
})

test.afterEach.always(async () => {
  sinon.restore()
  cote.Subscriber.setUseHostNames(false)
  await cote.drain({ timeout: 2000 })
})

test.serial(
  'a failed dispatch releases its timer and pending slot',
  async t => {
    const client = new cote.Requester({ name: 'caller', timeout: 10000 })
    const error = new Error('write failed')
    const peer = {
      id: 'peer',
      writable: true,
      write: sinon.stub().throws(error),
    }
    client.sock.socks.push(peer as unknown as Peer)
    try {
      t.is(await t.throwsAsync(client.send({ type: 'ping' })), error)
      t.is(client.pending, 0)
      t.deepEqual(Object.keys(client.sock.callbacks), [])
      t.is(client.queued.size, 0)
    } finally {
      client.sock.socks.pop()
    }
  }
)

test.serial('a connection completing after close is destroyed', t => {
  const client = new cote.Requester({ name: 'caller' })
  const connect = sinon.stub(client.sock, 'connect')
  client.onAdded({
    id: 'peer',
    address: '127.0.0.1',
    advertisement: { port: 8080 },
  } as PeerNode)
  client.close()
  const peer = { destroy: sinon.spy() }
  connect.firstCall.args[2]!(peer as unknown as Peer)
  t.true(peer.destroy.calledOnce)
  t.is(Reflect.get(peer, 'id'), undefined)
})

test.serial('a late bind cannot restart discovery after repeated close', t => {
  sinon.stub(Component.prototype, 'bindSocket')
  const service = new cote.Responder({ name: 'worker' })
  const close = sinon.spy(service.sock, 'close')
  service.close()
  service.close()
  service.sock.emit('bind')
  t.true(close.calledOnce)
  t.falsy(service.discovery)
})

test.serial('component port lookup errors propagate before binding', t => {
  const lookup = sinon.stub(portfinder, 'getPort')
  const service = new cote.Responder({ name: 'worker' })
  const error = new Error('no available port')
  t.is(
    t.throws(() => lookup.firstCall.args[1](error, 0)),
    error
  )
  t.falsy(service.sock.server)
})

test.serial(
  'monitor HTTP listener reports a failed lookup and ignores late startup',
  async t => {
    sinon.stub(Component.prototype, 'bindSocket')
    const lookup = sinon.stub(portfinder, 'getPort')
    const tool = new cote.MonitoringTool(5050)
    const onPort = lookup.getCalls().find(call => call.args[0].port === 5050)!
      .args[1]
    const error = new Error('no HTTP port')
    t.is(
      t.throws(() => onPort(error, 0)),
      error
    )
    await cote.drain()
    onPort(null!, 5050)
    t.false(tool.server.listening)
  }
)

test.serial(
  'a late connection acknowledges drain and closes in the same event',
  async t => {
    sinon.stub(Component.prototype, 'bindSocket')
    const service = new cote.Responder({ name: 'worker' })
    service.beginDrain()
    const peer = Object.assign(new EventEmitter(), { write: sinon.spy() })
    // EventEmitter snapshots the listeners before dispatch. The acknowledgement
    // removes the close listener, but its already scheduled invocation still runs.
    peer.once('close', () => {
      const [token] = service.acks.keys()
      service.sock.emit('message', { __coteDrainAck: token })
    })
    service.sock.emit('connect', peer)
    t.true(peer.write.calledOnce)
    t.is(service.pending, 1)
    const idle = service.whenIdle()
    peer.emit('close')
    await idle
    t.is(service.pending, 0)
    t.is(service.acks.size, 0)
  }
)

test.serial(
  'unknown requests can be ignored without logging or creating work',
  t => {
    sinon.stub(Component.prototype, 'bindSocket')
    const service = new cote.Responder(
      { name: 'worker' },
      { logUnknownEvents: false }
    )
    const reply = sinon.spy()
    service.sock.emit('message', { type: 'unknown' }, reply)
    t.true(reply.notCalled)
    t.is(service.pending, 0)
  }
)

test.serial('a duplicate reply cannot complete a request twice', t => {
  sinon.stub(Component.prototype, 'bindSocket')
  const service = new cote.Responder({ name: 'worker' })
  const write = sinon.spy()
  service.on('ping', (req, reply) => {
    reply(null, 'first')
    t.false(reply(null, 'second'))
  })
  service.sock.emit('message', { type: 'ping' }, write)
  t.true(write.calledOnce)
  t.is(write.firstCall.args[1], 'first')
  t.is(service.pending, 1)
  write.firstCall.args[2](true)
  t.is(service.pending, 0)
})

test.serial(
  'a subscriber drops messages in transit when shutdown begins',
  async t => {
    const subscriber = new cote.Subscriber({
      name: 'events',
      subscribesTo: ['ping'],
    })
    const receive = subscriber.sock.onmessage()
    const packet = subscriber.sock.sock.pack(['message::ping', { id: 1 }])
    const handler = sinon.spy()
    subscriber.on('ping', handler)
    receive(packet)
    const drain = cote.drain()
    receive(packet)
    await drain
    t.true(handler.calledOnceWithExactly({ id: 1 }))
  }
)

for (const version of [2, 4]) {
  test.serial(
    `Sockend refuses late socket calls and discovery updates on Socket.IO ${version}`,
    async t => {
      const socket = new EventEmitter()
      const namespace = Object.assign(new EventEmitter(), {
        sockets:
          version === 2 ? { client: socket } : new Map([['client', socket]]),
      })
      const io = { of: sinon.stub().returns(namespace) }
      const bridge = new cote.Sockend(
        io as unknown as import('socket.io').Server,
        { name: 'bridge' }
      )
      const advertise = (axon_type: string, namespace: string) => {
        const advertisement = {
          axon_type,
          namespace,
          key: bridge.advertisement.key,
          respondsTo: ['ping'],
        }
        const node = { advertisement } as PeerNode
        bridge.discovery.emit(
          'added',
          node,
          { event: 'hello', pid: 'p', iid: 'i', hostName: 'localhost' },
          { address: '127.0.0.1', port: 12345 }
        )
        return node
      }
      const node = advertise('rep', '')
      const send = sinon.stub(node.requester!, 'send')
      const ack = sinon.spy()
      const drain = cote.drain()
      socket.emit('ping', ack)
      socket.emit('ping', { id: 2 })
      t.true(ack.calledOnceWithExactly({ code: 'COTE_DRAINING' }))
      t.true(send.notCalled)
      t.falsy(advertise('rep', 'late').requester)
      t.falsy(advertise('pub-emitter', 'late').subscriber)
      t.true(io.of.calledOnce)
      await drain
      t.true(node.requester!.closed)
    }
  )
}
test.serial('monitor status matches host names when addresses differ', t => {
  cote.Subscriber.setUseHostNames(true)
  const subscriber = new cote.Subscriber({ name: 'events' })
  const status = sinon.spy()
  subscriber.monitorStatusPublisher = {
    sock: { socks: [{}] },
    emit: status,
    close: sinon.spy(),
  } as unknown as PubSocket
  const remote = {
    id: 'remote',
    hostName: 'publisher',
    address: '127.0.0.1',
    advertisement: {
      port: 8001,
      axon_type: 'pub-emitter',
      key: subscriber.advertisement.key,
    },
  } as PeerNode
  subscriber.discovery.nodes.other = {
    ...remote,
    id: 'other',
    advertisement: { ...remote.advertisement, key: 'another-key' },
  }
  subscriber.discovery.nodes.remote = remote
  const peer = { _host: 'publisher', remoteAddress: '::1', remotePort: 8001 }
  subscriber.sock.sock.socks.push(peer as Peer)
  try {
    subscriber.onMonitorInterval()
    t.deepEqual(status.firstCall.args[1].nodes, ['remote'])
  } finally {
    subscriber.sock.sock.socks.pop()
  }
})

test.serial(
  'the monitor displays a placeholder for a node without a listening port',
  t => {
    sinon.stub(Component.prototype, 'bindSocket')
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
    let screen = ''
    const output = new Writable({
      write(chunk, encoding, done) {
        screen += chunk.toString()
        done()
      },
    })
    const monitor = new cote.Monitor(
      { name: 'screen' },
      { interval: 50 },
      output
    )
    monitor.sock.sock.emit('bind')
    monitor.discovery!.nodes.client = {
      id: 'client',
      address: '127.0.0.1',
      advertisement: { name: 'caller' },
    } as PeerNode
    clock.tick(50)
    t.regex(screen, /----/)
    monitor.close()
  }
)

test.serial(
  'removing one destination preserves the remaining monitor links',
  t => {
    sinon.stub(Component.prototype, 'bindSocket')
    const { monitor } = new cote.MonitoringTool()
    monitor.sock.sock.emit('bind')
    const discovery = monitor.discovery!
    discovery.nodes.source = makePeer('source')
    const nodes = ['a', 'b']
    monitor.emit('status', { id: 'source', nodes })
    discovery.emit('removed', makePeer('a'))
    t.deepEqual(nodes, ['b'])
    discovery.emit('removed', makePeer('b'))
    t.deepEqual(nodes, [])
  }
)

test.serial(
  'concurrent responders probe one port at a time and bind distinct ports',
  async t => {
    const getPort = portfinder.getPort
    let active = 0
    let peak = 0
    sinon.stub(portfinder, 'getPort').callsFake((options, done) => {
      peak = Math.max(peak, ++active)
      getPort(options, (error, port) => {
        active--
        done(error, port)
      })
    })
    const workers = Array.from(
      { length: 6 },
      () => new cote.Responder({ name: 'worker' })
    )
    await Promise.all(
      workers.map(
        worker => new Promise(resolve => worker.sock.once('bind', resolve))
      )
    )
    t.is(peak, 1)
    t.is(
      new Set(
        workers.map(
          worker =>
            (worker.sock.server.address() as import('net').AddressInfo).port
        )
      ).size,
      workers.length
    )
  }
)

test.serial('unresolved socket ids do not add graph links', t => {
  sinon.stub(Component.prototype, 'bindSocket')
  const clock = sinon.useFakeTimers({
    toFake: ['setInterval', 'clearInterval'],
  })
  const publish = sinon.stub(cote.Publisher.prototype, 'publish')
  const { monitor, dashboard } = new cote.MonitoringTool()
  const send = sinon.spy(dashboard, 'emit')
  monitor.emit('status', { id: 'early', nodes: [] })
  clock.tick(5000)
  t.true(publish.notCalled)
  monitor.sock.sock.emit('bind')
  monitor.discovery!.nodes.source = makePeer('source')
  monitor.emit('status', { id: 'source', nodes: [null] })
  clock.tick(5000)
  t.true(publish.calledOnceWith('statusUpdate'))
  t.true(send.calledWith('statusUpdate', publish.firstCall.args[1]))
  t.like(publish.firstCall.args[1], { links: [{ source: 2, target: 1 }] })
})

test.serial(
  'late RPC and subscription connections reject retired local peers',
  t => {
    const local = new cote.Requester({ name: 'retiring' })
    const node = makePeer(local.discovery.me.id)
    node.processId = local.discovery.me.processId
    node.advertisement.port = 8080
    const client = new cote.Requester({ name: 'caller' })
    const subscriber = new cote.Subscriber({ name: 'events' })
    const rpc = sinon.stub(client.sock, 'connect')
    const sub = sinon.stub(subscriber.sock, 'connect')
    client.onAdded(node)
    subscriber.onAdded(node)
    local.close()
    for (const connect of [rpc, sub]) {
      const peer = { destroy: sinon.spy() }
      connect.firstCall.args[2]!(peer as unknown as Peer)
      t.true(peer.destroy.calledOnce)
      t.false('id' in peer)
    }
  }
)

test.serial(
  'a closed subscriber destroys pending subscriptions and ignores delayed hellos',
  t => {
    const subscriber = new cote.Subscriber({ name: 'events' })
    const sub = sinon.stub(subscriber.sock, 'connect')
    const node = makePeer('remote')
    node.advertisement.port = 8080
    subscriber.onAdded(node)
    subscriber.close()
    const peer = { destroy: sinon.spy() }
    sub.firstCall.args[2]!(peer as unknown as Peer)
    t.true(peer.destroy.calledOnce)
    subscriber.discovery.broadcast.emit(
      'hello',
      node,
      { iid: node.id, pid: node.processId },
      { address: node.address, port: node.port }
    )
    t.false(node.id in subscriber.discovery.nodes)
  }
)

test.serial(
  'subscriber deduplicates the same instance by host name or address',
  t => {
    const sub = new cote.Subscriber({ name: 'events' })
    const connect = sinon.stub(sub.sock, 'connect')
    const node = makePeer('same')
    node.advertisement.port = 8080
    const peer = {
      _host: node.hostName,
      remoteAddress: node.address,
      remotePort: 8080,
      id: node.id,
    }
    sub.sock.sock.socks.push(peer as Peer)
    try {
      for (const enabled of [true, false]) {
        cote.Subscriber.setUseHostNames(enabled)
        sub.onAdded(node)
        t.true(connect.notCalled)
      }
      sub.onAdded({ ...node, id: 'replacement' })
      t.true(connect.calledOnce)
    } finally {
      sub.sock.sock.socks.pop()
    }
  }
)

test.serial('another cote copy sharing the discovery process is live', t => {
  const client = new cote.Requester({ name: 'caller' })
  const node = makePeer('separate-copy')
  node.processId = client.discovery.me.processId
  client.discovery.broadcast.emit(
    'hello',
    node,
    {
      event: 'hello',
      pid: node.processId,
      iid: node.id,
      hostName: node.hostName,
    },
    { address: node.address, port: node.port }
  )
  t.false(client.discovery.isRetired(node))
  t.is(client.discovery.nodes[node.id]?.id, node.id)
})

test.serial(
  'lazy requests share one connection through identity verification',
  t => {
    const client = new cote.Requester({
      name: 'caller',
      lazy: true,
      routeByType: true,
    })
    const connect = sinon.stub(client.sock, 'connect')
    const node = makePeer('live')
    node.advertisement.instanceFrame = true
    client.onAdded(node)
    const route = client.routes.get(node.id)!
    client.demand.set('sum', 1)
    client.connectRoute(route)
    const peer = new EventEmitter() as Peer
    client.sock.socks.push(peer)
    try {
      connect.firstCall.args[2]!(peer)
      client.demand.set('average', 1)
      client.connectRoute(route)
      t.is(connect.callCount, 1)
      peer.verifyInstance!(client.sock.pack(['cote:instance:' + node.id]))
      t.is(peer.id, node.id)
      t.falsy(route.connecting)
    } finally {
      client.sock.socks.pop()
    }
  }
)

test.serial(
  'refused lazy connection releases its route for the next request',
  async t => {
    const client = new cote.Requester({
      name: 'retry',
      lazy: true,
      routeByType: true,
      timeout: 1500,
    })
    const { createServer, Socket } = await import('node:net')
    const server = createServer(socket => socket.end())
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve)
    )
    t.teardown(() => {
      server.close()
    })
    const node = makePeer('retry')
    node.advertisement.port = (
      server.address() as import('node:net').AddressInfo
    ).port
    client.onAdded(node)
    const closed = new Promise<void>(resolve =>
      client.sock.once('socket close', () => resolve())
    )
    // Keep ownership of the port. Refuse only the first dial.
    const stub = sinon.stub(Socket.prototype, 'connect').callsFake(function (
      this: import('node:net').Socket
    ) {
      return this.destroy(
        Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
      )
    })
    const first = t.throwsAsync(client.send({ type: 'ping' }), {
      message: 'lost connection',
    })
    stub.restore()
    await closed
    t.falsy(client.routes.get(node.id)!.connecting)
    t.is(client.demand.get('ping'), 1)
    await Promise.all([
      first,
      t.throwsAsync(client.send({ type: 'ping' }), {
        message: 'lost connection',
      }),
    ])
    t.is(client.demand.size, 0)
  }
)
test.serial(
  'a failed monitor attempt leaves other pending monitors alone',
  async t => {
    const { Socket } = await import('node:net')
    const client = new cote.Requester({ name: 'multi' })
    const a = makePeer('a'),
      b = makePeer('b')
    a.advertisement.port = 12345
    b.advertisement.port = 12346
    const attempts: import('node:net').Socket[] = []
    const stub = sinon.stub(Socket.prototype, 'connect').callsFake(function (
      this: import('node:net').Socket
    ) {
      attempts.push(this)
      return this
    })
    try {
      client.onMonitorAdded(a)
      client.onMonitorAdded(b)
      attempts[0].emit('close')
      client.onMonitorAdded(b)
      t.is(attempts.length, 2)
      client.onMonitorAdded(a)
      t.is(attempts.length, 3)
    } finally {
      stub.restore()
      for (const sock of attempts) sock.destroy()
    }
  }
)

test.serial(
  'synchronous dial errors release the route and restore the transport',
  async t => {
    const client = new cote.Requester({
      name: 'invalid',
      routeByType: true,
      lazy: true,
    })
    const node = makePeer('bad')
    client.onAdded(node)
    const route = client.routes.get(node.id)!
    const handle = client.sock.handleErrors
    sinon.stub(client.sock, 'connect').throws(new Error('dial failed'))
    await t.throwsAsync(client.send({ type: 'sum' }), {
      message: 'dial failed',
    })
    t.is(client.demand.size, 0)
    t.is(client.pending, 0)
    await t.throwsAsync(client.send({ type: 'sum', __timeout: 200 }), {
      message: 'dial failed',
    })
    t.false(route.connecting!)
    t.is(client.sock.handleErrors, handle)
  }
)

test.serial(
  'a refused subscriber dial retries only on a matching heartbeat',
  t => {
    const sub = new cote.Subscriber({ name: 'events' })
    const node = makePeer('publisher')
    Object.assign(node.advertisement, {
      port: 8080,
      axon_type: 'pub-emitter',
      key: sub.advertisement.key,
    })
    const dial = sinon.stub(sub.sock, 'connect')
    const attempt = new EventEmitter() as Peer
    dial.onFirstCall().callsFake(() => sub.sock.sock.handleErrors(attempt))
    const hello = () => sub.discovery.emit('helloReceived', node)
    sub.onAdded(node)
    hello()
    t.is(dial.callCount, 1)
    attempt.emit('close')
    hello()
    hello()
    t.is(dial.callCount, 2)
  }
)
