import cote from 'cote'
import { Server } from 'socket.io'
import { strict as assert } from 'node:assert'

interface Calculator {
  sum: (data: { a: number; b: number }) => { total: number }
  ping: () => string
}

const instance = cote({ log: false, port: 45000 + (process.pid % 10000) })
const worker = cote.create<Calculator>({ key: 'math' })
const client: cote.Actor<Calculator> = instance.create<Calculator>({
  key: 'math',
  timeout: 5000,
})
const sum = async ({ a, b }: Parameters<Calculator['sum']>[0]) => ({
  total: a + b,
})
worker.on('sum', sum).on('ping', (request, reply) => reply(null, 'pong'))

async function run() {
  const result = await client.send('sum', { a: 2, b: 5 })
  assert.equal(result.total, 7)
  assert.equal(await client.send('ping'), 'pong')
  const response = await client.send({ type: 'ping' })
  assert.equal(response.toUpperCase(), 'PONG')
  await new Promise<void>((resolve, reject) =>
    client.send('sum', { a: 2, b: 3 }, (err, value) => {
      if (err) return reject(err)
      assert.equal(value.total, 5)
      resolve()
    })
  )
  worker.off('sum', sum)
}
run().finally(() => cote.drain({ timeout: 5000 }))

// A library re-exporting a client must be able to emit its own declarations.
export function createClient() {
  return new cote.Requester<Calculator>({ name: 'client' })
}

// Compile-only cases verify contextual types as well as invalid calls.
export function check() {
  // @ts-expect-error Cote must not add global color properties to strings.
  'hello'.yellow
  const options: cote.DiscoveryOptions = {
    redis: { url: 'redis://localhost', port: 6379 },
  }
  const requester = new cote.Requester<Calculator>(
    { name: 'caller', routeByType: true },
    options
  )
  const responder = new cote.Responder<Calculator>({ name: 'service' })
  // @ts-expect-error a responder starts discovery after its socket binds
  responder.discovery.hello()
  responder.discovery?.hello()
  requester
    .send({ type: 'sum', a: 1, b: 2 })
    .then(value => value.total.toFixed())
  responder.on('sum', async ({ a, b }) => ({ total: a + b }))
  responder.on('cote:added', node => node.hostName.toUpperCase())
  client.send('ping', (error, value) => {
    // @ts-expect-error a timeout has no result
    value.toUpperCase()
    if (error) {
      const missing: undefined = value
      assert.equal(missing, undefined)
      return
    }
    value.toUpperCase()
  })
  client.send({ type: 'sum', a: 1, b: 2 }, (error, value) => {
    if (!error) value.total.toFixed()
  })
  client.on('sum', async ({ a, b }) => ({ total: a + b }))
  cote
    .on('ping', async () => 'pong')
    .send<string>('ping')
    .then(v => v.toUpperCase())
  const pending = new cote.PendingBalancedRequester<Calculator>({
    name: 'pending',
  })
  const timed = new cote.TimeBalancedRequester<Calculator>({ name: 'timed' })
  pending.send({ type: 'ping' }).then(text => text.toUpperCase())
  timed.send({ type: 'sum', a: 1, b: 2 }, (err, value) => {
    if (!err) value.total.toFixed()
  })
  // @ts-expect-error Both balanced requesters enforce the payload shape.
  pending.send({ type: 'sum', a: 1 })
  // @ts-expect-error Unknown operation.
  timed.send({ type: 'other' })
  // @ts-expect-error Responses retain their inferred types.
  pending.send({ type: 'ping' }).then(text => text.toFixed())
  // @ts-expect-error No application fields on ping.
  client.send('ping', { a: 1 })
  // @ts-expect-error Requests must have a single object payload.
  cote.create<{ invalid: (n: number) => string }>()
  // @ts-expect-error Two positional arguments cannot be sent.
  cote.create<{ invalid: (a: number, b: number) => number }>()
  const optional = cote.create<{
    lookup: (data?: { id: number }) => Promise<string>
  }>()
  const optionalWorker = new cote.Responder<{
    lookup: (data?: { id: number }) => string
  }>({ name: 'lookup' })
  optionalWorker.once('lookup', async req => {
    // @ts-expect-error a responder may also receive the operation without data
    req.id.toFixed()
    return req.id?.toFixed() ?? 'none'
  })
  optional.on('lookup', async req => {
    // @ts-expect-error lookup can be called without data
    req.id.toFixed()
    return req.id?.toFixed() ?? 'none'
  })
  client.send('ping', error => error?.message)
  pending.send({ type: 'ping' }, error => error?.message)
  timed.send({ type: 'ping' }, error => error?.message)
  optional.send('lookup').then(text => text.toUpperCase())
  optional.send('lookup', { id: 1 })
  // @ts-expect-error If supplied, lookup requires a numeric id.
  optional.send('lookup', { id: '1' })
  // @ts-expect-error The ping handler must return a string
  responder.on('ping', async () => 1)
  const publisher = new cote.Publisher<{ tick: (value: number) => void }>({
    name: 'source',
  })
  const subscriber = new cote.Subscriber<{ tick: (value: number) => void }>({
    name: 'sink',
  })
  publisher.publish('tick', 1)
  subscriber.on('tick', n => n.toFixed())
  // @ts-expect-error Unknown event
  client.send('typo')
  // @ts-expect-error Both operands are required
  client.send('sum')
  // @ts-expect-error Empty payload for the editor completion probe
  worker.send('sum', {})
  // @ts-expect-error Missing operand in object form
  client.send({ type: 'sum', a: 1 })
  // @ts-expect-error Wrong payload
  client.send('sum', { a: 1, b: '2' })
  // @ts-expect-error Wrong result
  worker.on('sum', async () => ({ total: '5' }))
  // @ts-expect-error Wrong callback response
  worker.on('sum', (request, reply) => reply(null, '5'))
  // @ts-expect-error Wrong response property
  client.send('ping').then(v => v.total)
  // @ts-expect-error Unknown message
  requester.send({ type: 'missing' })
  // @ts-expect-error Topic requires a number
  publisher.publish('tick', '1')
  // @ts-expect-error Missing Socket.IO server
  new cote.Sockend({}, { name: 'invalid' })
  type In = { ping: (id: number) => void }
  type Out = { pong: (id: number) => void }
  const io = new Server<In, Out, {}, { userId: string }>()
  type Events = { paid: (data: { id: number }) => void }
  const actor: cote.Actor<Calculator, Events> = cote.create<
    Calculator,
    Events
  >()
  actor
    .subscribe('paid', data => data.id.toFixed())
    .on('ping', async () => 'pong')
  actor.publish('paid', { id: 1 })
  // @ts-expect-error Wrong event payload
  actor.publish('paid', { id: '1' })
  // @ts-expect-error RPC and event names are separate
  actor.subscribe('ping', () => {})
  actor.sockend(io).requesterTransformators.push((data, socket) => {
    data.id = socket.data.userId.toLowerCase()
    // @ts-expect-error Invalid outgoing event
    socket.emit('ping', 1)
  })
  const bridge = new cote.Sockend(io, { name: 'bridge' })
  bridge.requesterTransformators.push((data, socket) => {
    data.user = socket.data.userId.toLowerCase()
    socket.emit('pong', 1)
    // @ts-expect-error Authenticated socket data has a string id
    socket.data.userId = 123
    // @ts-expect-error Wrong Socket.IO payload
    socket.emit('pong', '1')
  })
}

export function checkComponents() {
  const responder = new cote.Responder<Calculator>({
    name: 'worker',
    routeByType: true,
  })
  responder.once('sum', async ({ a, b }) => ({ total: a + b }))
  responder.many('ping', 2, async () => 'pong')
  responder.prependListener('sum', sum)
  // @ts-expect-error One-shot listeners must obey the contract too.
  responder.once('typo', async () => 42)
  // @ts-expect-error A number is not a valid sum response.
  responder.many('sum', 2, async () => 42)
  // @ts-expect-error The underlying requester retains the Actor contract.
  client.requester?.send({ type: 'bad' })
  // @ts-expect-error The underlying responder retains the Actor contract.
  worker.responder?.on('ping', async () => false)
  const sink = new cote.Subscriber<{ tick: (n: number) => void }>({
    name: 'sink',
  })
  sink.once('tick', n => n.toFixed())
  // @ts-expect-error A tick payload is numeric.
  sink.once('tick', n => n.toUpperCase())
  const pending = new cote.PendingBalancedRequester<Calculator>({
    name: 'pending',
  })
  const selected: string | undefined = pending.send({ type: 'ping' }, () => {})
  selected?.toLowerCase()
  const timed = new cote.TimeBalancedRequester<Calculator>({ name: 'timed' })
  timed.send({ type: 'ping' }, (error, value, timing) => {
    // @ts-expect-error Only success guarantees a string
    value.toUpperCase()
    if (!error) value.toUpperCase()
    timing?.averageTime.toFixed()
    // @ts-expect-error Timing metadata is optional when no response arrives.
    timing.averageTime.toFixed()
  })
  const monitor = new cote.Monitor({ name: 'monitor' })
  monitor.on('status', status => {
    status.nodes.map(id => id?.toUpperCase())
    // @ts-expect-error Status is a graph update, not an arbitrary payload.
    status.missing()
  })
  const tool = new cote.MonitoringTool(5555)
  tool.monitor.on('status', status => status.id.toUpperCase())
  tool.server.close()
  return { responder, sink, pending, timed, monitor, tool }
}

export function checkDiscovery(client: cote.Requester<Calculator>) {
  const d = client.discovery
  d.on('added', (node, packet, remote) => {
    node.lastSeen.toFixed()
    packet.iid.toUpperCase()
    remote.address.toUpperCase()
  })
  d.once('promotion', node => node.weight.toFixed())
  d.join('messages', payload => {
    // @ts-expect-error a custom channel must narrow untrusted data first
    payload.body
  })
  d.send('messages', { hello: true })
  d.leave('messages')
  // @ts-expect-error discovery events carry nodes
  d.on('removed', (id: string) => id)
  // @ts-expect-error a local node has no remote receive timestamp
  d.me.lastSeen
}
