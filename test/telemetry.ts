import { fork } from 'node:child_process'
import path from 'node:path'
import { context, newSpan } from '../src/monitoring-tool/trace'
import test from 'ava'
import { once } from 'node:events'
import util from 'node:util'
import sinon from 'sinon'
import { io } from 'socket.io-client'
import cote from '../src'
import {
  Recorder,
  Telemetry,
  type Report,
} from '../src/monitoring-tool/telemetry'
import peer from './helpers/peer'
import { until } from './helpers/requests'
import type Component from '../src/components/component'

cote({
  port: 37000 + (process.pid % 10000),
  environment: 'telemetry-' + process.pid,
  helloInterval: 100,
  log: false,
})
test.afterEach.always(async () => {
  await cote.drain({ timeout: 2000 })
})

test.serial(
  'payloads require explicit consent and sampling does not affect counters',
  t => {
    const plain = new Recorder(false),
      detailed = new Recorder(true)
    const event = { kind: 'event' as const, time: 1, operation: 'paid' }
    const body = { secret: 'test-only' }
    plain.record(event, body)
    detailed.record(event, body)
    const stub = sinon.stub(util, 'inspect').throws()
    try {
      detailed.record(event, body)
    } finally {
      stub.restore()
    }
    for (let i = 0; i < 150; i++) plain.record(event)
    const batch = plain.snapshot('a', [])
    t.is(batch.events, 151)
    t.is(batch.rows.length, 100)
    t.is(batch.dropped, 51)
    t.false(JSON.stringify(batch).includes('secret'))
    const rows = detailed.snapshot('b', []).rows
    t.regex(rows[0].payload!, /test-only/)
    t.is(rows[1].payload, '[unavailable]')
    t.is(plain.snapshot('a', []).rows.length, 0)
  }
)

test.serial(
  'retries, late joins and errors preserve per-peer pending counts across reports',
  t => {
    const recorder = new Recorder(false)
    const call = { time: 1, operation: 'sum', peer: 'one', requestId: 'r' }
    recorder.record({ ...call, kind: 'reply', ms: 2 })
    recorder.record({ ...call, kind: 'request' })
    t.is(recorder.snapshot('a', []).peers.one.pending, 1)
    recorder.record({ ...call, kind: 'retry' })
    recorder.record({ ...call, kind: 'request', peer: 'two' })
    recorder.record({ ...call, kind: 'error', peer: 'two' })
    const { peers } = recorder.snapshot('a', [])
    t.is(peers.one.pending, 0)
    t.is(peers.two.errors, 1)
    t.is(peers.two.pending, 0)
  }
)

async function dashboard(payloads = false, traceAll?: boolean) {
  const { monitor, server } = new cote.MonitoringTool(0, { payloads, traceAll })
  await until('monitor bound', () => !!monitor.discovery && server.listening)
  const port = (server.address() as import('node:net').AddressInfo).port
  const socket = io('http://127.0.0.1:' + port + '/monitoring', {
    forceNew: true,
    reconnection: false,
  })
  const reports: Report[] = []
  socket.on('telemetry', r => reports.push(r))
  await new Promise<void>(resolve => socket.once('connect', resolve))
  const remote = peer(monitor.discovery!.me.id)
  remote.advertisement = { ...monitor.advertisement, type: 'monitor' }
  function attach(client: Component) {
    const discovery = client.discovery!
    monitor.discovery!.nodes[discovery.me.id] = peer(discovery.me.id)
    discovery.emit(
      'added',
      remote,
      { event: 'hello', pid: 'p', iid: 'i', hostName: 'localhost' },
      { address: '127.0.0.1', port: 12345 }
    )
  }
  return { monitor, remote, reports, attach, socket }
}

test.serial(
  'actual Socket.IO telemetry identifies the responder, keeps discovery directional and restores the fast path',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.PendingBalancedRequester({
      name: 'checkout',
      key: 'orders',
      timeout: 2000,
    })
    const responder = new cote.Responder({ name: 'warehouse', key: 'orders' })
    responder.on('order', async () => 42)
    responder.on('hold', (_, reply) => {
      setTimeout(() => reply(null, 1), 200)
    })
    const original = client.sendToPeer
    const request = client.request
    await until('responder', () => client.sock.socks.some(s => !!s.id))
    panel.attach(client)
    const originalEmit = responder.emit
    panel.attach(responder)
    await until(
      'both observers',
      () => client.sendToPeer !== original && responder.emit !== originalEmit
    )
    t.is(await client.send({ type: 'order', secret: 'private-value' }), 42)
    await t.throwsAsync(client.send({ type: 'hold', __timeout: 60 }))
    await until(
      'requester and responder reports',
      () =>
        panel.reports.some(r => r.rows.some(a => a.kind === 'timeout')) &&
        panel.reports.some(r => r.id === responder.discovery!.me.id)
    )
    const batches = panel.reports.filter(r => r.id === client.discovery.me.id)
    const rows = batches.flatMap(r => r.rows)
    t.deepEqual(
      rows.map(a => a.kind),
      ['request', 'reply', 'request', 'timeout']
    )
    t.is(rows[0].requestId, rows[1].requestId)
    t.is(rows[1].peer, responder.discovery!.me.id)
    t.true(batches[0].visible.includes(responder.discovery!.me.id))
    t.is(rows[1].payload, undefined)
    t.false(JSON.stringify(batches).includes('private-value'))
    const last = batches.at(-1)!
    t.deepEqual(last.operations.request, ['order', 'hold'])
    t.deepEqual(last.operations.reply, ['order'])
    t.deepEqual(last.operations.timeout, ['hold'])
    const service = panel.reports
      .filter(r => r.id === responder.discovery!.me.id)
      .at(-1)!
    t.true(service.handlers!.includes('order'))
    t.true(service.operations.handled!.includes('order'))
    t.is(batches.at(-1)!.strategy, 'Pending balanced')
    t.is(batches.at(-1)!.peers[responder.discovery!.me.id].timeouts, 1)
    panel.monitor.close()
    await until('unhook', () => client.sendToPeer === original)
    t.is(client.request, request)
    t.is(await client.send({ type: 'order' }), 42)
  }
)

test.serial(
  'only the consenting monitor sees opted-in publications, with independent disconnects',
  async t => {
    const full = await dashboard(true),
      plain = await dashboard()
    t.teardown(() => {
      full.socket.close()
      plain.socket.close()
    })
    const source = new cote.Publisher(
      { name: 'orders' },
      { monitorPayloads: true }
    )
    const original = source.sock.emit
    await until('publisher', () => !!source.discovery)
    full.attach(source)
    plain.attach(source)
    await until(
      'both reports',
      () => full.reports.length > 0 && plain.reports.length > 0
    )
    source.publish('created', { order: 'example-12' })
    await until('event', () =>
      [full, plain].every(p => p.reports.some(r => r.events === 1))
    )
    t.regex(full.reports.flatMap(r => r.rows)[0].payload!, /example-12/)
    t.false(JSON.stringify(plain.reports).includes('example-12'))
    source.discovery!.emit('removed', full.remote)
    await until(
      'first disconnected',
      () => full.monitor.sock.sock.socks.length === 0
    )
    t.not(source.sock.emit, original)
    source.discovery!.emit('removed', plain.remote)
    await until('restored', () => source.sock.emit === original)
  }
)

test.serial(
  'a pending connection can be cancelled before the monitor accepts it',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.Requester(
      { name: 'cancelled' },
      { useHostNames: true, ignoreProcess: true }
    )
    const observer = new Telemetry(client)
    const original = client.request
    const channel = panel.monitor.sock.sock
    // Open the independent status connection without racing UDP discovery.
    const connected = once(channel, 'connect')
    client.onMonitorAdded(panel.remote)
    const [status] = await connected
    const accepted = once(channel, 'connect')
    observer.connect(panel.remote)
    observer.close()
    const [cancelled] = await accepted
    t.not(cancelled, status)
    await until('socket removed', () => !channel.socks.includes(cancelled))
    t.true(channel.socks.includes(status))
    t.is(client.request, original)
  }
)

test.serial(
  'queued timeouts, retries and aborts do not get counted as replies',
  async t => {
    const panel = await dashboard(true)
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.Requester({
      name: 'checkout',
      key: 'retry',
      timeout: 3000,
    })
    const original = client.request
    panel.attach(client)
    await until('attached', () => client.request !== original)
    await t.throwsAsync(client.send({ type: 'early', __timeout: 40 }))
    const queued = client.send({ type: 'cancel' })
    client.abortPending()
    await t.throwsAsync(queued)
    const service = new cote.Responder({ name: 'one', key: 'retry' })
    const held: Array<() => void> = []
    service.on('reserve', (_, reply) => {
      held.push(() => reply(null, 1))
    })
    service.on('barrier', async () => true)
    await until('connected', () => client.sock.socks.some(s => !!s.id))
    const lost = client.send({ type: 'reserve' })
    client.abortPending()
    await t.throwsAsync(lost)
    const rerouted = client.send({
      type: 'reserve',
      __timeout: 80,
      secret: 'never-capture',
    })
    const [id, reply] = Object.entries(client.sock.callbacks)[0]
    reply.sock.drainId = 'test-drain'
    delete client.sock.callbacks[id]
    reply({ __coteRejected: 'test-drain' })
    await t.throwsAsync(rerouted)
    delete reply.sock.drainId
    await until('both delayed handlers', () => held.length === 2)
    for (const release of held) release()
    // The reply to this request follows both late frames on the same socket.
    t.true(await client.send({ type: 'barrier' }))
    t.is(service.pending, 0)
    client.telemetry!.notifyDrain()
    await until('report after late replies', () =>
      panel.reports.some(r =>
        r.rows.some(row => row.operation === 'barrier' && row.kind === 'reply')
      )
    )
    const rows = panel.reports.flatMap(r => r.rows)
    t.deepEqual(
      rows.slice(0, 6).map(row => row.kind),
      ['timeout', 'error', 'request', 'error', 'request', 'retry']
    )
    t.is(
      panel.reports.reduce((sum, r) => sum + (r.unassignedTimeouts || 0), 0),
      rows.filter(row => row.kind === 'timeout' && !row.peer).length
    )
    const timeouts = rows.filter(row => row.kind === 'timeout' && !row.peer)
    t.deepEqual(
      timeouts.map(row => row.operation),
      ['early', 'reserve']
    )
    t.true(timeouts[0].ms! >= 30)
    t.true(timeouts[1].ms! >= 70)
    t.true(timeouts[1].ms! >= timeouts[1].time - rows[4].time)
    t.false(JSON.stringify(panel.reports).includes('never-capture'))
    t.deepEqual(
      rows.filter(row => row.kind === 'reply').map(row => row.operation),
      ['barrier']
    )
  }
)

test.serial('reports from undiscovered sources are ignored', async t => {
  const panel = await dashboard()
  t.teardown(() => {
    panel.socket.close()
  })
  const source = new cote.Publisher(
    { name: 'unknown' },
    { port: 51000 + (process.pid % 10000) }
  )
  await until('advertisement', () => !!source.discovery)
  const telemetry = new Telemetry(source)
  const original = source.sock.emit
  telemetry.connect(panel.remote)
  await until('observer', () => source.sock.emit !== original)
  const id = source.discovery!.me.id
  let received = false
  panel.monitor.sock.on('telemetry', (report: Report) => {
    if (report.id === id) received = true
  })
  telemetry.notifyDrain()
  await until('unknown report reached monitor', () => received)
  // Use the same channel and dashboard to prove later reports arrive in order.
  panel.monitor.discovery!.nodes[id] = peer(id)
  source.publish('known', 1)
  telemetry.notifyDrain()
  await until('known report', () =>
    panel.reports.some(r => r.rows.some(row => row.operation === 'known'))
  )
  t.true(panel.reports.every(r => r.operations.event?.includes('known')))
  telemetry.close()
})

test.serial(
  'Sockend reports anonymous clients and removes disconnected sockets',
  async t => {
    const panel = await dashboard()
    const { Server } = await import('socket.io')
    const server = new Server(0)
    const gateway = new cote.Sockend(server, { name: 'Web', key: 'test' })
    const endpoint = peer('endpoint')
    Object.assign(endpoint.advertisement, {
      key: gateway.advertisement.key,
      axon_type: 'rep',
      namespace: 'shop',
      respondsTo: ['checkout'],
    })
    gateway.discovery.emit(
      'added',
      endpoint,
      { event: 'hello', pid: 'p', iid: 'i', hostName: 'localhost' },
      { address: '127.0.0.1', port: 12345 }
    )
    const publisher = peer('publisher')
    Object.assign(publisher.advertisement, {
      key: gateway.advertisement.key,
      axon_type: 'pub-emitter',
      namespace: 'feed',
      broadcasts: ['paid'],
    })
    gateway.discovery.emit(
      'added',
      publisher,
      { event: 'hello', pid: 'p', iid: 'i', hostName: 'localhost' },
      { address: '127.0.0.1', port: 12345 }
    )
    const port = (server.httpServer.address() as import('node:net').AddressInfo)
      .port
    const socket = io('http://127.0.0.1:' + port + '/shop', {
      auth: { token: 'never-expose' },
    })
    t.teardown(async () => {
      socket.close()
      panel.socket.close()
      await server.close()
    })
    await until('web connected', () => socket.connected)
    panel.attach(gateway)
    await until('client', () =>
      panel.reports.some(r => r.web?.[0]?.count === 1)
    )
    const bridge = endpoint.requester!
    const original = bridge.request
    panel.attach(bridge)
    await until('bridge telemetry', () => bridge.request !== original)
    socket.emit('checkout', { __timeout: 60 }, () => {})
    await until('anonymous client trace', () =>
      panel.reports.some(r => r.rows.some(row => row.client === 1))
    )
    const report = panel.reports.find(r => r.web)!
    t.deepEqual(report.web, [
      { namespace: '/shop', clients: [1], count: 1 },
      { namespace: '/feed', clients: [], count: 0 },
    ])
    t.false(JSON.stringify(report).includes(socket.id!))
    t.false(JSON.stringify(report).includes('never-expose'))
    const sockets = server.of('/shop').sockets
    const extras = Array.from({ length: 21 }, (_, i) => 'extra-' + i)
    for (const id of extras) sockets.set(id, Object.create(null))
    t.is(gateway.webClients()[0].count, 22)
    t.is(gateway.webClients()[0].clients.length, 20)
    for (const id of extras) sockets.delete(id)
    socket.close()
    await until('disconnect', () =>
      panel.reports.some(r => r.web?.[0]?.count === 0)
    )
  }
)

test.serial(
  'subscriber reports deliveries separately from publication counts',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const subscriber = new cote.Subscriber({
      name: 'Audit',
      namespace: 'audit',
    })
    const original = subscriber.emit
    subscriber.on('receipt.sent', () => {})
    panel.attach(subscriber)
    await until('subscribed', () => subscriber.emit !== original)
    subscriber.emit('audit::receipt.sent', { secret: 'private' })
    subscriber.emit('audit::other')
    subscriber.emit('cote:added', peer('other'))
    await until('received', () => panel.reports.some(r => r.rows.length > 0))
    const report = panel.reports.find(r => r.rows.length)!
    t.is(report.events, 0)
    t.deepEqual(report.handlers, ['receipt.sent'])
    t.deepEqual(report.operations.received, ['receipt.sent'])
    t.deepEqual(
      report.rows.map(r => [r.operation, r.kind]),
      [['receipt.sent', 'received']]
    )
    t.false(JSON.stringify(report).includes('private'))
    subscriber.discovery.emit('removed', panel.remote)
    await until('subscriber detached', () => subscriber.emit === original)
    t.is(subscriber.emit, original)
  }
)

test('operation discovery outlives samples and bounds high-cardinality topics', t => {
  const recorder = new Recorder(false)
  for (let i = 0; i < 256; i++)
    recorder.record({ time: i, operation: String(i), kind: 'event' })
  recorder.remember('event', '0')
  const first = recorder.snapshot('x', [])
  t.false(first.truncated)
  t.is(first.rows.length, 100)
  t.is(first.operations.event!.length, 256)
  recorder.remember('event', 'extra')
  const next = recorder.snapshot('x', [])
  t.true(next.truncated)
  t.deepEqual(next.operations, first.operations)
  t.is(next.rows.length, 0)
})

test.serial(
  'concurrent traces isolate their parent, survive awaits and leave wire payloads untouched',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const first = new cote.Requester({ name: 'web', key: 'web', timeout: 3000 })
    const checkout = new cote.Responder({ name: 'checkout', key: 'web' })
    const second = new cote.Requester({
      name: 'payments',
      key: 'bank',
      timeout: 3000,
    })
    const bank = new cote.Responder({ name: 'bank', key: 'bank' })
    bank.on('charge', async req => {
      t.deepEqual(Object.keys(req).sort(), ['id', 'type'])
      return req.id
    })
    bank.on('fail', async () => {
      throw Error('private-error')
    })
    checkout.on('failed-buy', async () => second.send({ type: 'fail' }))
    checkout.on('buy', async req => {
      await new Promise(resolve => setTimeout(resolve, Number(req.id) % 3))
      return second.send({ type: 'charge', id: req.id })
    })
    await until(
      'connected',
      () => !!first.sock.socks[0]?.id && !!second.sock.socks[0]?.id
    )
    const original = second.request
    for (const c of [first, second, checkout, bank]) panel.attach(c)
    await until(
      'attached',
      () => second.request !== original && first.request !== original
    )
    const ids = Array.from({ length: 10 }, (_, i) => i)
    t.deepEqual(
      await Promise.all(
        ids.map(id => first.send(Object.freeze({ type: 'buy', id })))
      ),
      ids
    )
    await t.throwsAsync(first.send({ type: 'failed-buy' }), {
      message: 'private-error',
    })
    checkout.beginDrain()
    await until(
      'full traces',
      () =>
        panel.reports.some(r => r.draining) &&
        panel.reports.flatMap(r => r.rows).filter(row => row.kind === 'error')
          .length === 2 &&
        panel.reports.flatMap(r => r.rows).filter(row => row.kind === 'request')
          .length === 22
    )
    const rows = panel.reports.flatMap(r => r.rows)
    const requests = rows.filter(r => r.kind === 'request')
    const failures = rows.filter(r => r.kind === 'error')
    t.deepEqual(failures.map(r => r.operation).sort(), ['fail', 'failed-buy'])
    t.is(new Set(failures.map(r => r.traceId)).size, 1)
    const roots = requests.filter(r => r.operation === 'buy')
    t.is(new Set(roots.map(r => r.traceId)).size, 10)
    for (const root of roots) {
      const children = requests.filter(r => r.parentId === root.spanId)
      t.is(children.length, 1)
      t.is(children[0].traceId, root.traceId)
    }
    t.false(JSON.stringify(rows).includes('private-error'))
  }
)
test.serial(
  'invalid trace frames are ignored and metrics do not replay payloads',
  async t => {
    const { inbound } = await import('../src/monitoring-tool/trace.js')
    const { History } = await import('../src/monitoring-tool/history.js')
    inbound(
      { traceId: 'invalid', spanId: 'bad' },
      req => t.is(req.type, 'ok'),
      { type: 'ok' },
      () => {}
    )
    const history = new History()
    const recorder = new Recorder(true)
    for (let i = 1; i <= 100; i++) {
      const entry = {
        time: i,
        peer: 'p',
        operation: 'test',
        requestId: String(i),
      }
      recorder.record({ ...entry, kind: 'request' })
      recorder.record({ ...entry, kind: 'reply', ms: i }, 'secret')
    }
    history.record(recorder.snapshot('x', ['x', 'y', 'monitor']))
    history.topology(new Set(['x', 'y', 'z']), 2, 1, 2)
    const sample = history.sample()
    t.deepEqual(sample.mesh, {
      components: 3,
      processes: 2,
      hosts: 1,
      connections: 2,
      reporters: 1,
      sightings: 1,
      possible: 6,
    })
    history.topology(new Set(['y']), 1, 1, 0)
    t.is(history.sample().mesh?.reporters, 0)
    t.is(sample.requests, 100)
    t.is(sample.replies, 100)
    t.is(sample.p95, 48)
    t.is(sample.dropped, 100)
    t.false(JSON.stringify(history.rows).includes('secret'))
    const report = recorder.snapshot('x', [])
    report.rows = Array(6001).fill({
      kind: 'retry',
      time: 0,
      operation: 'test',
    })
    history.record(report)
    t.is(history.rows.length, 6000)
    for (let i = 0; i < 301; i++) history.sample(Date.now() + 5000 + i * 1000)
    t.is(history.points.length, 300)
  }
)

test.serial(
  'unrecognized roles report presence without requester hooks',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const agent = new cote.Subscriber({ name: 'other' })
    Object.defineProperty(agent, 'type', { value: 'other' })
    panel.attach(agent)
    await until('presence', () => panel.reports.length > 0)
    t.deepEqual(panel.reports[0].rows, [])
    agent.close()
  }
)

test.serial(
  'publication spans fan out, survive async republication and preserve legacy arguments',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const scope = { key: 'fanout', namespace: 'billing' }
    const source = new cote.Publisher({ ...scope, name: 'source' })
    const relay = new cote.Publisher({ name: 'relay', key: 'audit' })
    const first = new cote.Subscriber({
      ...scope,
      name: 'first',
      subscribesTo: ['paid'],
    })
    const second = new cote.Subscriber({ ...scope, name: 'second' })
    const audit = new cote.Subscriber({ name: 'audit', key: 'audit' })
    const seen: unknown[][] = []
    first.on('paid', async (...args) => {
      seen.push(args)
      await Promise.resolve()
      relay.publish('posted', args[0])
    })
    second.on('paid', (...args) => seen.push(args))
    audit.on('posted', (...args) => seen.push(args))
    await until(
      'plain subscribers',
      () =>
        source.sock.sock.socks.length === 2 &&
        relay.sock.sock.socks.length === 1
    )
    t.true(source.sock.sock.socks.every(peer => peer.traceFrame === undefined))
    const original = first.sock.listeners[0].fn
    const components = [source, relay, first, second, audit]
    for (const component of components) panel.attach(component)
    await until(
      'traced subscribers',
      () =>
        source.sock.sock.socks.filter(s => s.traceFrame).length === 2 &&
        !!relay.sock.sock.socks[0]?.traceFrame
    )
    await until(
      'monitor attached',
      () => new Set(panel.reports.map(r => r.id)).size === 5
    )
    const data = { traceId: 'private', spanId: 'not-metadata' }
    const pack = sinon.spy(source.sock.sock, 'pack')
    t.teardown(() => pack.restore())
    let snapshots = 0
    const closed = new (await import('node:net')).Socket()
    closed.destroy()
    source.sock.sock.socks.push(closed)
    source.publish('paid', {
      toJSON() {
        snapshots++
        return data
      },
    })
    source.sock.sock.socks.pop()
    t.is(snapshots, 1)
    t.is(pack.callCount, 1)
    t.is((pack.firstCall.args[0][2] as string).length, 108)
    await until(
      'full publication trace',
      () => panel.reports.flatMap(r => r.rows).length >= 5
    )
    const rows = panel.reports.flatMap(r => r.rows)
    t.deepEqual(seen, [[data], [data], [data]])
    t.is(new Set(rows.map(r => r.traceId)).size, 1)
    t.is(new Set(rows.map(r => r.spanId)).size, 5)
    const root = rows.find(r => r.kind === 'event' && r.operation === 'paid')!
    t.is(rows.filter(r => r.parentId === root.spanId).length, 2)
    const posted = rows.find(
      r => r.kind === 'event' && r.operation === 'posted'
    )!
    t.true(
      rows.some(r => r.spanId === posted.parentId && r.parentId === root.spanId)
    )
    t.true(
      rows.some(
        r =>
          r.parentId === posted.spanId && r.publisher === relay.discovery!.me.id
      )
    )
    t.false(JSON.stringify(rows).includes('private'))
    first.discovery.emit('removed', panel.remote)
    await until(
      'mixed subscriptions',
      () => source.sock.sock.socks.filter(s => s.traceFrame).length === 1
    )
    source.publish('paid', data)
    await until('mixed deliveries', () => seen.length === 6)
    t.deepEqual(seen.slice(3), [[data], [data], [data]])
    panel.monitor.close()
    await until(
      'unmonitored subscriptions',
      () =>
        first.sock.listeners[0].fn === original &&
        source.sock.sock.socks.every(peer => !peer.traceFrame)
    )
    source.publish('paid', data)
    await until('plain publication', () => seen.length === 9)
    t.deepEqual(seen.slice(6), [[data], [data], [data]])
    const { delivery } = await import('../src/monitoring-tool/trace.js')
    t.is(delivery({ traceId: 'invalid', spanId: 'invalid' }), undefined)
  }
)

test.serial(
  'a late publisher negotiates only while observed and a delayed stop cannot tear down a new session',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const sub = new cote.Subscriber({ name: 'observer', key: 'late' })
    const original = sub.sock.listeners[0].fn
    const emit = sub.emit
    const seen: unknown[][] = []
    sub.on('ping', (...args) => seen.push(args))
    panel.attach(sub)
    await until('subscriber observed', () => sub.emit !== emit)
    const pub = new cote.Publisher({ name: 'late', key: 'late' })
    await until('late negotiation', () => !!pub.sock.sock.socks[0]?.traceFrame)
    pub.publish('ping', 1)
    await until('plain publication', () => seen.length === 1)
    const remote = pub.sock.sock.socks[0]
    remote.pause()
    sub.discovery.emit('removed', panel.remote)
    await until('detached before acknowledgement', () => sub.emit === emit)
    t.not(sub.sock.listeners[0].fn, original)
    panel.attach(sub)
    await until('reconnected', () => sub.emit !== emit)
    remote.resume()
    const publish = pub.sock.emit
    panel.attach(pub)
    await until('publisher observed', () => pub.sock.emit !== publish)
    pub.publish('ping', 2)
    await until('delivery after reconnect', () => seen.length === 2)
    t.deepEqual(seen, [[1], [2]])
    t.not(sub.sock.listeners[0].fn, original)
    const local = sub.sock.sock.socks[0]
    // Pause the far end so the subscriber is half-closed during detach.
    remote.pause()
    local.end()
    t.false(local.writable)
    sub.discovery.emit('removed', panel.remote)
    await until('monitor disconnect', () => sub.emit === emit)
    remote.resume()
    local.destroy()
    await until('socket cleanup', () => sub.sock.listeners[0].fn === original)
    t.is(sub.sock.listeners.length, 1)
  }
)

test.serial(
  'a monitored requester keeps the legacy wire format for peers without tracing',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const req = new cote.Requester({
      name: 'legacy-client',
      key: 'legacy-wire',
      timeout: 1500,
    })
    const rep = new cote.Responder({
      name: 'legacy-service',
      key: 'legacy-wire',
    })
    rep.on('ping', async data => Object.keys(data))
    const pack = req.packRequest
    await until('connected', () => !!req.sock.socks[0]?.id)
    const peer = req.sock.socks[0]
    const msg = { type: 'ping' }
    t.deepEqual(
      req.packRequest(msg, [msg, 'extra'], 'id', peer),
      req.sock.pack([msg, 'extra', 'id'])
    )
    panel.attach(req)
    await until('observed', () => req.packRequest !== pack)
    const node = req.discovery.nodes[peer.id!]
    const legacy = sinon.stub(node.advertisement, 'traceFrame').value(undefined)
    try {
      t.deepEqual(await req.send(msg), ['type'])
    } finally {
      legacy.restore()
    }
    panel.monitor.close()
    await until('original encoder restored', () => req.packRequest === pack)
    t.deepEqual(await req.send(msg), ['type'])
  }
)

test.serial(
  'a late status connection cannot restart reporting after close',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.Requester(
      { name: 'closing' },
      { ignoreProcess: true }
    )
    const accepted = once(panel.monitor.sock.sock, 'connect')
    client.onMonitorAdded(panel.remote)
    const disconnected = once(
      client.monitorStatusPublisher!.sock,
      'socket close'
    )
    client.close()
    await Promise.all([accepted, disconnected])
    t.is(client.monitorInterval, undefined)
  }
)

test.serial(
  'compact publication context is negotiated per subscriber and preserves legacy tracing',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const key = 'compact'
    const pub = new cote.Publisher({ name: 'events', key })
    const sub = new cote.Subscriber({ name: 'consumer', key })
    const { context, delivery } =
      await import('../src/monitoring-tool/trace.js')
    const spans: unknown[] = []
    sub.on('ping', () => spans.push(context.getStore()))
    await until('publisher bound', () => !!pub.discovery)
    panel.attach(pub)
    panel.attach(sub)
    await until('tracing enabled', () => !!pub.sock.sock.socks[0]?.traceFrame)
    sub.sock.sock.socks[0].write(
      sub.sock.sock.pack(['cote:publication:v1', 'compact'])
    )
    await until(
      'compact negotiation',
      () => pub.sock.sock.socks[0]?.traceFrame === 'compact'
    )
    const pack = sinon.spy(pub.sock.sock, 'pack')
    t.teardown(() => pack.restore())
    pub.publish('ping', 1)
    await until('first', () => spans.length === 1)
    const wire = pack.firstCall.args[0][2]
    t.is(typeof wire, 'string')
    t.is((wire as string).length, 108)
    sub.sock.sock.socks[0].write(sub.sock.sock.pack(['cote:publication:v1']))
    await until(
      'legacy tracing',
      () => pub.sock.sock.socks[0]?.traceFrame === true
    )
    pub.publish('ping', 2)
    await until('second', () => spans.length === 2)
    t.is(typeof pack.lastCall.args[0][2], 'object')
    for (const span of spans)
      t.is((span as { publisher: string }).publisher, pub.discovery!.me.id)
    for (const invalid of ['bad', 'z'.repeat(108)])
      t.is(delivery(invalid), undefined)
  }
)

test('full activity samples still count publications and learn both directions', t => {
  const recorder = new Recorder(true)
  for (let i = 0; i < 100; i++) recorder.publication('event', 'first')
  recorder.publication('event', 'late', undefined, { secret: true })
  recorder.publication('received', 'delivery')
  const report = recorder.snapshot('source', [])
  t.is(report.events, 101)
  t.is(report.dropped, 2)
  t.is(report.rows.length, 100)
  t.deepEqual(report.operations.event, ['first', 'late'])
  t.deepEqual(report.operations.received, ['delivery'])
  t.false(JSON.stringify(report).includes('secret'))
  recorder.publication('received', 'after', undefined, { visible: true })
  const next = recorder.snapshot('source', [])
  t.is(next.events, 0)
  t.is(next.dropped, 0)
  t.regex(next.rows[0].payload!, /visible/)
})

test.serial(
  'saturated publishers count every event and preserve child traces',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const sub = new cote.Subscriber({ name: 'sink', key: 'budget' })
    const pub = new cote.Publisher({ name: 'source', key: 'budget' })
    const original = pub.sock.emit
    const seen: (string | undefined)[] = []
    sub.on('ping', () => seen.push(context.getStore()?.traceId))
    await until('publisher ready', () => !!pub.discovery)
    panel.attach(sub)
    panel.attach(pub)
    await until(
      'observed',
      () => pub.sock.emit !== original && !!pub.sock.sock.socks[0]?.traceFrame
    )
    for (let i = 0; i < 101; i++) pub.publish('ping', i)
    const parent = newSpan()
    context.run(parent, () => pub.publish('ping', 101))
    await until('all events', () => seen.length === 102)
    t.truthy(seen[99])
    t.truthy(seen[100])
    t.is(new Set(seen).size, 102)
    t.is(seen[101], parent.traceId)
    await until('counters', () =>
      panel.reports.some(r => r.events === 102 && r.dropped === 2)
    )
    pub.publish('ping', 102)
    await until('next interval', () => seen.length === 103)
    t.truthy(seen[102])
  }
)

for (const traceAll of [false, true]) {
  test.serial('RPC trace budget with traceAll=' + traceAll, async t => {
    const panel = await dashboard(false, traceAll)
    t.teardown(() => {
      panel.socket.close()
    })
    const req = new cote.Requester({
      name: 'client',
      key: 'budget-rpc',
      timeout: 2000,
    })
    const rep = new cote.Responder({ name: 'server', key: 'budget-rpc' })
    let release!: () => void
    const secondHalf = new Promise<void>(resolve => {
      release = resolve
    })
    let received = 0
    rep.on('probe', async () => {
      if (++received > 51) await secondHalf
      return context.getStore()?.traceId ?? 'plain'
    })
    const original = req.request
    await until('connected', () => req.sock.socks.some(s => !!s.id))
    panel.attach(req)
    await until('observed', () => req.request !== original)
    const probe = () => req.send({ type: 'probe' })
    const parent = newSpan()
    const requests = [
      ...Array.from({ length: 101 }, probe),
      context.run(parent, probe),
    ]
    // Force separate request and reply windows even on a fast machine.
    req.telemetry!.notifyDrain()
    try {
      await Promise.all(requests.slice(0, 51))
      req.telemetry!.notifyDrain()
    } finally {
      release()
    }
    const results = await Promise.all(requests)
    req.telemetry!.notifyDrain()
    t.not(results[99], 'plain')
    t.is(results[100] === 'plain', !traceAll)
    t.is(results[101], parent.traceId)
    const id = rep.discovery!.me.id
    const batches = () =>
      panel.reports.filter(r => r.id === req.discovery.me.id && r.peers[id])
    await until(
      'all replies counted',
      () => batches().reduce((sum, r) => sum + r.peers[id].replies, 0) >= 102
    )
    const reports = batches()
    t.true(reports.filter(r => r.peers[id].replies > 0).length >= 2)
    t.is(
      reports.reduce((sum, r) => sum + r.peers[id].replies, 0),
      102
    )
    t.is(
      reports.reduce((sum, r) => sum + r.rows.length + r.dropped, 0),
      204
    )
    for (const report of reports) {
      t.is(
        report.rows.length,
        Math.min(100, report.peers[id].requests + report.peers[id].replies)
      )
    }
    t.is(reports.at(-1)!.peers[id].pending, 0)
  })
}

test('reject malformed publication batches before dispatching any handlers', async t => {
  const { unpackBatch } = await import('../src/monitoring-tool/publications.js')
  const handler = sinon.spy()
  const marker = 'b:' + newSpan().traceId
  const ids = newSpan().traceId + newSpan().spanId
  for (const body of [
    null,
    '',
    '{}',
    '[1]',
    JSON.stringify(Array(130).fill(0)),
    JSON.stringify([ids, 1, 'bad', 2]),
    JSON.stringify(['g'.repeat(72), 1]),
    ' '.repeat(65537),
  ])
    unpackBatch(marker, [body, marker], 1, handler)
  t.false(handler.called)
})

for (const traceAll of [true, false]) {
  test.serial(
    'mixed publication batches preserve order and payloads, traceAll=' +
      traceAll,
    async t => {
      const panel = await dashboard(false, traceAll)
      t.teardown(() => {
        panel.socket.close()
      })
      const sub = new cote.Subscriber({ name: 'sink', key: 'mix' })
      const pub = new cote.Publisher({ name: 'source', key: 'mix' })
      const original = pub.sock.emit
      const seen: unknown[] = []
      sub.on('one', v => seen.push(v))
      sub.on('two', v => seen.push(v))
      await until('ready', () => !!pub.discovery)
      panel.attach(sub)
      panel.attach(pub)
      await until(
        'batch enabled',
        () =>
          pub.sock.emit !== original &&
          pub.sock.sock.socks[0]?.traceFrame === 'batch'
      )
      const obj = { i: 0 }
      const large = '⭐'.repeat(23000)
      const bin = Buffer.from([1, 2, 3])
      for (let i = 0; i < 96; i++) {
        obj.i = i
        pub.publish('one', obj)
      }
      pub.publish('two', bin)
      pub.publish('two', large)
      pub.publish('one', undefined)
      pub.publish('two', 'end')
      pub.publish('one', 42)
      await until('all received', () => seen.length === 101)
      t.deepEqual(seen, [
        ...Array.from({ length: 96 }, (_, i) => ({ i })),
        bin,
        large,
        null,
        'end',
        42,
      ])
    }
  )
}

test('compact text decoder respects subscription patterns and falls back for other AMP layouts', async t => {
  const { compactReader } = await import('../src/components/framing.js')
  const { pack } = await import('../src/components/framing.js')
  const fn = sinon.spy(),
    fallback = sinon.spy()
  const socket = {
    listeners: [{ event: 'message::*', re: /^message::(.+)$/, fn }],
  }
  const read = compactReader(
    socket as unknown as import('../src/transport').SubSocket,
    fallback
  )
  const marker = 'a'.repeat(108)
  read(pack(['message::orders', 'Şirket', marker]))
  read(pack(['other', 'ignored', marker]))
  t.true(fn.calledOnceWithExactly('orders', 'Şirket', marker))
  const frames = [
    pack(['cote:instance:id']),
    pack([Buffer.alloc(1), null, marker]),
    pack(['message::orders', Buffer.from([1, 2]), marker]),
    pack(['message::orders', null, 'b:' + newSpan().traceId]),
    pack(['message::orders', null, Buffer.alloc(110)]),
  ]
  for (const frame of frames) read(frame)
  t.deepEqual(
    fallback.args,
    frames.map(f => [f])
  )
})

test('publication metadata retains client zero without inventing a client for other spans', t => {
  const recorder = new Recorder(false)
  recorder.publication('event', 'paid', newSpan(0))
  recorder.publication('event', 'paid', newSpan())
  t.deepEqual(
    recorder.snapshot('source', []).rows.map(row => row.client),
    [0, undefined]
  )
})

test.serial(
  'an unrecognized trace argument stays visible to legacy subscribers',
  async t => {
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const sub = new cote.Subscriber({ name: 'legacy', key: t.title })
    const original = sub.emit
    const received: unknown[][] = []
    sub.on('paid', (...args) => received.push(args))
    panel.attach(sub)
    await until('attached', () => sub.emit !== original)
    sub.sock.onmessage()(sub.sock.sock.pack(['message::paid', 42, 'legacy']))
    t.deepEqual(received, [[42, 'legacy']])
  }
)

test.serial(
  'directed requests preserve subset isolation with and without traceAll',
  async t => {
    const scope = { key: 'directed-telemetry', namespace: 'stock' }
    const client = new cote.Requester({
      ...scope,
      name: 'checkout',
      timeout: 2000,
    })
    const calls: unknown[][] = []
    const services = ['east', 'west'].map(subset => {
      const service = new cote.Responder({ ...scope, name: subset, subset })
      service.on('pick', async req => {
        calls.push([
          subset,
          Object.hasOwn(req, '__subset'),
          context.getStore()?.traceId,
        ])
        return subset
      })
      return service
    })
    await until(
      'both warehouses',
      () => client.sock.socks.filter(s => s.id).length === 2
    )
    const request = { type: 'pick', __subset: 'west' }
    t.is(await client.send(request), 'west')
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const original = client.sendToPeer
    panel.attach(client)
    await until('traceAll active', () => client.sendToPeer !== original)
    t.is(await client.send(request), 'west')
    t.is(request.__subset, 'west')
    await t.throwsAsync(
      client.send({ type: 'pick', __subset: 'north', __timeout: 100 })
    )
    await until('directed reply', () =>
      panel.reports.some(r => r.rows.some(a => a.kind === 'reply'))
    )
    const reply = panel.reports
      .flatMap(r => r.rows)
      .find(a => a.kind === 'reply')!
    t.truthy(reply.traceId)
    const rows = panel.reports.flatMap(r => r.rows)
    for (const kind of ['request', 'reply'])
      t.like(
        rows.find(r => r.kind === kind)!,
        { requestedSubset: 'west', responderSubset: 'west' }
      )
    await until('unrouted timeout', () =>
      panel.reports.some(r => r.rows.some(a => a.kind === 'timeout'))
    )
    t.like(
      panel.reports.flatMap(r => r.rows).find(r => r.kind === 'timeout')!,
      { requestedSubset: 'north' }
    )
    t.is(reply.peer, services[1].discovery!.me.id)
    t.deepEqual(calls, [
      ['west', false, undefined],
      ['west', false, reply.traceId],
    ])
  }
)

test.serial(
  'closing a traced publisher flushes same-turn deliveries',
  async t => {
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const pub = new cote.Publisher({ name: 'source', key: t.title })
    const sub = new cote.Subscriber({ name: 'sink', key: t.title })
    const seen: number[] = []
    sub.on('one', (value: number) => seen.push(value))
    await until('ready', () => !!pub.discovery)
    panel.attach(sub)
    panel.attach(pub)
    const original = pub.sock.emit
    await until(
      'tracing',
      () =>
        pub.sock.emit !== original &&
        pub.sock.sock.socks[0]?.traceFrame === 'batch'
    )
    const closed = once(sub.sock.sock, 'socket close')
    const clock = sinon.useFakeTimers({ toFake: ['Date'] })
    try {
      pub.publish('one', 1)
      pub.publish('one', 2)
      pub.close()
    } finally {
      clock.restore()
    }
    await closed
    t.deepEqual(seen, [1, 2])
  }
)

test.serial(
  'monitor heartbeat restores both dropped channels exactly once',
  async t => {
    const panel = await dashboard()
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.Requester(
      { name: 'recover' },
      { ignoreProcess: true }
    )
    const original = client.request
    panel.attach(client)
    const socket = panel.monitor.sock.sock
    await until(
      'both channels',
      () =>
        socket.socks.length === 2 &&
        client.request !== original &&
        !!client.monitorInterval
    )
    for (const s of socket.socks) s.destroy()
    await until(
      'detached',
      () =>
        !socket.socks.length &&
        client.request === original &&
        !client.monitorInterval
    )
    const hello = () => client.discovery.emit('helloReceived', panel.remote)
    hello()
    hello()
    await until(
      'both channels restored',
      () =>
        socket.socks.length === 2 &&
        client.request !== original &&
        !!client.monitorInterval
    )
    hello()
    await t.throwsAsync(client.send({ type: 'absent', __timeout: 50 }))
    await until('reports resume', () =>
      panel.reports.some(r => r.rows.some(a => a.kind === 'timeout'))
    )
    t.is(socket.socks.length, 2)
    client.close()
    hello()
    await until('shutdown', () => !socket.socks.length)
    t.is(client.request, original)
  }
)

test.serial(
  'mixed subscriber formats reject oversized publications before delivery',
  async t => {
    const { publicationEncoder } = await import('../src/components/framing.js')
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const pub = new cote.Publisher({ name: 'source', key: 'limited' })
    const original = pub.sock.emit
    const received: string[][] = [[], []]
    for (const messages of received) {
      const sub = new cote.Subscriber({ name: 'sink', key: 'limited' })
      sub.on('a', value => messages.push(value))
    }
    await until('both subscribers', () => pub.sock.sock.socks.length === 2)
    panel.attach(pub)
    await until('trace active', () => pub.sock.emit !== original)
    const socket = pub.sock.sock
    socket.pack = publicationEncoder(1024)
    for (const [first, second] of [
      [undefined, 'batch'],
      ['batch', undefined],
      ['compact', true],
    ] as const) {
      socket.socks[0].traceFrame = first
      socket.socks[1].traceFrame = second
      t.throws(() => pub.publish('a', 'x'.repeat(940)), {
        instanceOf: RangeError,
      })
    }
    for (const peer of socket.socks) peer.traceFrame = undefined
    pub.publish('a', 'done')
    await until('delivery barrier', () =>
      received.every(list => list.includes('done'))
    )
    t.deepEqual(
      received.map(list => list.length),
      [1, 1]
    )
  }
)

test.serial(
  'promise failures and single argument callback successes have distinct telemetry',
  async t => {
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const client = new cote.Requester({ name: 'client', timeout: 2000 })
    const rep = new cote.Responder({ name: 'worker' })
    rep.on('text', async () => {
      throw 'denied'
    })
    rep.on('object', async () => {
      throw { code: 403 }
    })
    rep.on('legacy', (_, reply) => reply('ok'))
    const original = client.request
    panel.attach(client)
    await until('observing', () => original !== client.request)
    for (const type of ['text', 'object']) {
      const [result] = await Promise.allSettled([client.send({ type })])
      t.is(result.status, 'rejected')
    }
    t.is(
      await new Promise(resolve => client.send({ type: 'legacy' }, resolve)),
      'ok'
    )
    const outcomes = () =>
      panel.reports
        .flatMap(report => report.rows)
        .filter(row => row.kind !== 'request')
    await until('three outcomes', () => outcomes().length === 3)
    t.deepEqual(
      outcomes().map(row => [row.operation, row.kind]),
      [
        ['text', 'error'],
        ['object', 'error'],
        ['legacy', 'reply'],
      ]
    )
  }
)

test.serial(
  'mixed peers receive one JSON snapshot per publication',
  async t => {
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const pub = new cote.Publisher({ name: 'source', key: 'snapshot' })
    const original = pub.sock.emit
    const values: number[] = []
    for (let i = 0; i < 3; i++) {
      const sub = new cote.Subscriber({ name: 'sink' + i, key: 'snapshot' })
      sub.on('event', data => values.push(data.id))
      panel.attach(sub)
    }
    await until('publisher ready', () => !!pub.discovery)
    panel.attach(pub)
    const peers = pub.sock.sock.socks
    await until(
      'three traced peers',
      () =>
        pub.sock.emit !== original &&
        peers.length === 3 &&
        peers.every(p => p.traceFrame === 'batch')
    )
    peers[0].traceFrame = undefined
    peers[1].traceFrame = true
    let id = 0
    pub.publish('event', { toJSON: () => ({ id: ++id }) })
    await until('fanout', () => values.length === 3)
    t.deepEqual(values, [1, 1, 1])
    t.is(id, 1)
  }
)

for (const overlap of [true, false])
  test.serial(
    'regression traced ordering ' +
      (overlap ? 'overlapping subscriptions' : 'bound publisher'),
    async t => {
      const panel = await dashboard(false, true)
      t.teardown(() => {
        panel.socket.close()
      })
      const sub = new cote.Subscriber({
        name: 'sink',
        key: t.title,
        subscribesTo: overlap ? ['*', 'update'] : ['*'],
      })
      const pub = new cote.Publisher({ name: 'source', key: t.title })
      const send = pub.publish.bind(pub)
      const originalEmit = pub.sock.emit
      const seen: unknown[] = []
      sub.on('update', x => seen.push(x))
      await until('ready', () => !!pub.discovery)
      panel.attach(sub)
      panel.attach(pub)
      await until(
        'negotiated',
        () =>
          pub.sock.emit !== originalEmit && !!pub.sock.sock.socks[0]?.traceFrame
      )
      const now = sinon.stub(Date, 'now').returns(Date.now())
      try {
        pub.publish('update', 1)
        pub.publish('update', 2)
        if (overlap) pub.publish('update', 3)
        else send('update', 3)
      } finally {
        now.restore()
      }
      await until('delivered', () => seen.length >= (overlap ? 6 : 3))
      t.deepEqual(seen, overlap ? [1, 1, 2, 2, 3, 3] : [1, 2, 3])
    }
  )

test.serial(
  'limited subscriber receives a traced burst larger than its frame budget',
  async t => {
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const pub = new cote.Publisher({ name: 'publisher', key: t.title })
    const emit = pub.sock.emit
    await until('publisher ready', () => !!pub.discovery)
    panel.attach(pub)
    const child = fork(
      path.join(__dirname, 'fixtures/limited-subscriber.js'),
      [
        'telemetry-' + process.pid,
        String(37000 + (process.pid % 10000)),
        t.title,
      ],
      { env: { ...process.env, COTE_MAX_FRAME_BYTES: '1024' } }
    )
    t.teardown(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exit = once(child, 'exit')
      child.kill()
      await exit
    })
    const seen: unknown[] = []
    child.on('message', entry => seen.push(entry))
    await until(
      'tracing negotiated',
      () => pub.sock.emit !== emit && !!pub.sock.sock.socks[0]?.traceFrame
    )
    const values = Array.from({ length: 32 }, (_, i) => i)
    const clock = sinon.stub(Date, 'now').returns(Date.now())
    try {
      for (const value of values) pub.publish('tick', value)
    } finally {
      clock.restore()
    }
    await until(
      'burst delivered or connection dropped',
      () => seen.length >= values.length || seen.includes('disconnected')
    )
    t.deepEqual(
      seen,
      values.map(value => ({ value, traced: true }))
    )
  }
)

test.serial(
  'endpoint regression tracing validates frames without subscribers',
  async t => {
    const { publicationEncoder } = await import('../src/components/framing.js')
    const panel = await dashboard(false, true)
    t.teardown(() => {
      panel.socket.close()
    })
    const pub = new cote.Publisher({ name: 'alone', key: t.title })
    const original = pub.sock.emit
    await until('publisher discovery', () => Boolean(pub.discovery))
    pub.sock.sock.pack = publicationEncoder(1024)
    const oversized = () => pub.publish('a', 'x'.repeat(2048))
    t.throws(oversized, { instanceOf: RangeError })
    panel.attach(pub)
    await until('trace active', () => pub.sock.emit !== original)
    t.throws(oversized, { instanceOf: RangeError })
  }
)
