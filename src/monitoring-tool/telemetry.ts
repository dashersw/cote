import { jsonBody, maxFrame, publicationEncoder } from '../components/framing'
import { batchLimit, Publications, unpackBatch } from './publications'
import { RemoteError } from '../components/error-protocol'
import util from 'node:util'
import { randomUUID } from 'node:crypto'
import type Subscriber from '../components/subscriber'
import type Responder from '../components/responder'
import type { Peer } from '../transport'
import { context, delivery, inbound, newSpan, type Span } from './trace'
import type Sockend from '../components/sockend'
import type Component from '../components/component'
import type { PeerNode } from '../components/discovery'
import type Requester from '../components/requester'
import type Publisher from '../components/publisher'
import { axon } from '../transport'

type Kind =
  'request' | 'reply' | 'timeout' | 'error' | 'event' | 'received' | 'retry'
interface Activity extends Partial<Span> {
  kind: Kind
  time: number
  operation: string
  peer?: string
  requestedSubset?: string
  responderSubset?: string
  requestId?: string
  ms?: number
  payload?: string
}
interface Counts {
  requests: number
  replies: number
  errors: number
  timeouts: number
  elapsed: number
  pending: number
}
function counters(pending = 0): Counts {
  return {
    requests: 0,
    replies: 0,
    errors: 0,
    timeouts: 0,
    elapsed: 0,
    pending,
  }
}
export interface Report {
  pendingIds?: string[]
  draining?: boolean
  unassigned?: number
  unassignedTimeouts?: number
  handlers?: string[]
  operations: Partial<Record<Kind | 'handled', string[]>>
  truncated: boolean
  web?: ReturnType<Sockend['webClients']>
  strategy?: string
  id: string
  visible: string[]
  rows: Activity[]
  dropped: number
  events: number
  peers: Record<string, Counts>
}

// A bounded sample for inspection, independent of the exact interval counters.
const activityLimit = 100

export class Recorder {
  private rows: Activity[] = []
  private dropped = 0
  private unassigned = 0
  private unassignedTimeouts = 0
  private events = 0
  private inflight = new Set<string>()
  private peers = new Map<string, Counts>()
  private operations = new Map<Kind | 'handled', Set<string>>()
  private truncated = false
  private lastKind?: Kind | 'handled'
  private lastOperation?: string
  constructor(
    private payloads: boolean,
    private traceAll = false
  ) {}

  get wantsRoot() {
    return this.traceAll || this.rows.length < activityLimit
  }

  // Keep the type inventory independent of the sampled activity feed.
  remember(kind: Kind | 'handled', operation: string) {
    if (kind === this.lastKind && operation === this.lastOperation) return
    this.lastKind = kind
    this.lastOperation = operation
    let names = this.operations.get(kind)
    if (!names) this.operations.set(kind, (names = new Set()))
    if (names.size < 256) names.add(operation)
    else if (!names.has(operation)) this.truncated = true
  }
  // Skip allocations for publications outside the activity sample.
  publication(
    kind: 'event' | 'received',
    operation: string,
    span?: Span,
    data?: unknown
  ) {
    if (kind === 'event') this.events++
    this.remember(kind, operation)
    if (this.rows.length >= activityLimit) {
      this.dropped++
      return
    }
    const row: Activity = { kind, operation, time: Date.now() }
    if (span) {
      row.traceId = span.traceId
      row.spanId = span.spanId
      if (span.parentId !== undefined) row.parentId = span.parentId
      if (span.publisher !== undefined) row.publisher = span.publisher
      if (span.client !== undefined) row.client = span.client
    }
    this.append(row, data)
  }
  record(row: Activity, data?: unknown) {
    if (row.kind === 'event') this.events++
    if (row.peer) {
      if (row.kind === 'request') this.inflight.add(row.requestId!)
      else if (!this.inflight.delete(row.requestId!)) return
      let counts = this.peers.get(row.peer)
      if (!counts) this.peers.set(row.peer, (counts = counters()))
      if (row.kind === 'request') {
        counts.requests++
        counts.pending++
      } else {
        counts.pending--
        if (row.kind === 'reply') {
          counts.replies++
          counts.elapsed += row.ms!
        }
        if (row.kind === 'error') counts.errors++
        if (row.kind === 'timeout') counts.timeouts++
      }
    }
    if (!row.peer && row.kind === 'timeout') this.unassignedTimeouts++
    if (!row.peer && row.kind === 'error') this.unassigned++
    this.remember(row.kind, row.operation)
    if (this.rows.length >= activityLimit) {
      this.dropped++
      return
    }
    this.append({ ...row }, data)
  }
  private append(entry: Activity, data: unknown) {
    if (this.payloads && data !== undefined) {
      try {
        entry.payload = util
          .inspect(data, {
            depth: 3,
            maxArrayLength: 12,
            maxStringLength: 256,
            customInspect: false,
            getters: false,
          })
          .slice(0, 1024)
      } catch {
        entry.payload = '[unavailable]'
      }
    }
    this.rows.push(entry)
  }
  snapshot(id: string, visible: string[]): Report {
    const pendingIds: string[] = []
    for (const request of this.inflight) {
      if (pendingIds.length === activityLimit) break
      pendingIds.push(request)
    }
    const report = {
      pendingIds,
      id,
      visible,
      rows: this.rows,
      operations: Object.fromEntries(
        Array.from(this.operations, ([kind, names]) => [kind, [...names]])
      ),
      truncated: this.truncated,
      dropped: this.dropped,
      unassigned: this.unassigned,
      unassignedTimeouts: this.unassignedTimeouts,
      events: this.events,
      peers: Object.fromEntries(this.peers),
    }
    this.rows = []
    this.unassignedTimeouts = this.unassigned = this.dropped = this.events = 0
    for (const [key, value] of this.peers) {
      if (value.pending) this.peers.set(key, counters(value.pending))
      else this.peers.delete(key)
    }
    return report
  }
}

// Install instance hooks only while a telemetry socket is connected. Normal
// dispatch, peer selection, callback handling and publishing stay untouched.
function userTopic(topic: unknown): topic is string {
  return (
    typeof topic === 'string' &&
    !topic.startsWith('cote:') &&
    topic !== 'newListener' &&
    topic !== 'removeListener'
  )
}

function localName(component: Component, topic: string) {
  const namespace = component.advertisement.namespace
  return component.type === 'sub-emitter' &&
    namespace &&
    topic.startsWith(namespace + '::')
    ? topic.slice(namespace.length + 2)
    : topic
}

const origins = new WeakMap<object, number>()
// Install discovery hooks once. Normal message dispatch never consults telemetry.
export function Traceable(base: typeof Component) {
  const start = base.prototype.startDiscovery
  base.prototype.startDiscovery = function () {
    if (this.type === 'rep') prepareResponder(this as Responder)
    if (this.type === 'pub-emitter') preparePublisher(this as Publisher)
    start.call(this)
    const watch = (obj: PeerNode) => {
      const adv = obj.advertisement
      if (
        adv.type === 'monitor' &&
        !this.closed &&
        !this.draining &&
        adv.telemetry &&
        adv.port &&
        this.advertisement.key.startsWith(adv.key) &&
        obj.processId !== this.discovery!.me.processId
      ) {
        this.telemetry ??= new Telemetry(this)
        this.telemetry.connect(obj)
      }
    }
    this.discovery?.on('added', watch)
    this.discovery?.on('helloReceived', watch)
    this.discovery?.on('removed', obj => this.telemetry?.disconnect(obj.id))
  }
}

// Only control messages enter this handler. Plain requests go straight to receive.
function prepareResponder(server: Responder) {
  server.advertisement.traceFrame = 'rpc-v1'
  const control = server.control
  const receive = server.receive.bind(server)
  server.control = function (req, cb) {
    if (!req.__coteTrace?.data?.type) return control.call(this, req, cb)
    inbound(req.__coteTrace, receive, req.__coteTrace.data, cb)
  }
}

const enable = 'cote:publication:v1'
const disable = 'cote:publication:stop'
function preparePublisher(source: Publisher) {
  source.advertisement.traceFrame = 'pub-v1'
  const socket = source.sock.sock
  socket.onmessage = peer =>
    axon.Socket.prototype.onmessage.call({
      emit(_event, capability, token) {
        peer.traceFrame =
          capability === enable && (token === 'compact' || token === 'batch')
            ? token
            : capability === enable
        if (capability === disable && typeof token === 'string')
          peer.write(socket.pack([disable, token]))
      },
    })
}

// The stop acknowledgement follows all in-flight publications on the same TCP
// stream. Keep decoding until then, even if the monitor disconnects mid-flight.
const subscriptions = new WeakMap<Subscriber, { start(): void; stop(): void }>()
function observeSubscriber(sub: Subscriber) {
  const previous = subscriptions.get(sub)
  if (previous) {
    previous.start()
    return previous.stop
  }
  const socket = sub.sock.sock
  const originals = sub.sock.listeners.map(listener => {
    const { fn, event } = listener
    const arity = event.split('*').length
    listener.fn = function (...args) {
      if (args.length !== arity + 1) return fn(...args)
      const marker = args[arity]
      if (typeof marker === 'string' && marker.startsWith('b:'))
        return unpackBatch(marker, args, arity, fn)
      const span = delivery(marker)
      if (!span) return fn(...args)
      if (arity === 2) return context.run(span, fn, args[0], args[1])
      args.pop()
      return context.run(span, fn, ...args)
    }
    return () => {
      listener.fn = fn
    }
  })
  const peers = new Map<Peer, string>()
  let active = false
  function restore() {
    if (active || peers.size) return
    sub.sock.off(disable)
    socket.off('socket close', closed)
    for (const reset of originals) reset()
    subscriptions.delete(sub)
  }
  function closed(peer: Peer) {
    peers.delete(peer)
    restore()
  }
  sub.sock.on(disable, token => {
    for (const [peer, id] of peers) if (token === id && id) closed(peer)
  })
  socket.on('socket close', closed)
  function connect(peer: Peer) {
    if (
      peer.writable &&
      peer.id &&
      sub.discovery.nodes[peer.id]?.advertisement.traceFrame === 'pub-v1'
    ) {
      peers.set(peer, '')
      // Axon iterates subscriptions before frames. Batches would reorder overlaps.
      // A remote publisher can batch up to the protocol limit regardless of our cap.
      const batch = originals.length === 1 && maxFrame >= batchLimit
      peer.write(socket.pack([enable, batch ? 'batch' : 'compact']))
    }
  }
  function start() {
    active = true
    socket.on('identified', connect)
    for (const peer of socket.socks) connect(peer)
  }
  function stop() {
    active = false
    socket.off('identified', connect)
    for (const [peer] of peers) {
      if (!peer.writable) continue
      const token = randomUUID()
      peers.set(peer, token)
      peer.write(socket.pack([disable, token]))
    }
    restore()
  }
  subscriptions.set(sub, { start, stop })
  start()
  return stop
}

function flush(peer: Peer) {
  peer.uncork()
}

function batch(peer: Peer) {
  if (peer.writableCorked) return
  peer.cork()
  process.nextTick(flush, peer)
}

function observe(component: Component, recorders: Set<Recorder>) {
  // Keep propagating children, even when the local sample is full.
  function wantsRoot() {
    for (const recorder of recorders) if (recorder.wantsRoot) return true
    return false
  }
  function record(row: Activity, data?: unknown) {
    for (const recorder of recorders) recorder.record(row, data)
  }
  if (component.type === 'sockend') {
    const gateway = component as Sockend
    const capture: Sockend['requesterTransformators'][number] = (
      data,
      socket
    ) => {
      origins.set(data, gateway.clientNumber(socket))
    }
    gateway.requesterTransformators.push(capture)
    return () => {
      gateway.requesterTransformators = gateway.requesterTransformators.filter(
        fn => fn !== capture
      )
    }
  }
  if (component.type === 'pub-emitter') {
    const publisher = component as Publisher
    const emit = publisher.sock.emit
    const prefix = publisher.wireTopic('').length
    const batches = new WeakMap<Peer, Publications>()
    let lastSend = -1
    let collecting = false
    const reset = () => {
      collecting = false
    }
    function drain() {
      for (const peer of publisher.sock.sock.socks) batches.get(peer)?.flush()
    }
    // Previously bound publish methods also pass through this socket.
    publisher.sock.emit = (wire, data) => {
      const topic = wire.slice(prefix)
      if (!context.getStore() && !wantsRoot()) {
        drain()
        emit(wire, data)
        for (const recorder of recorders) recorder.publication('event', topic)
        return
      }
      // Don't schedule a flush for isolated sends. Once a burst starts,
      // stay in batch mode until the next tick to preserve wire order.
      const now = Date.now()
      if (!collecting && lastSend === now) {
        collecting = true
        process.nextTick(reset)
      }
      lastSend = now
      const span = newSpan()
      const socket = publisher.sock.sock
      const publisherId = publisher.discovery!.me.id
      // Encode once per format, even when legacy and traced subscribers coexist.
      let snapshot: string | Buffer | undefined
      let plain: Buffer | undefined,
        traced: Buffer | undefined,
        compact: Buffer | undefined
      let payload: unknown = data
      const encode = (peer: Peer) =>
        peer.traceFrame === 'compact' || peer.traceFrame === 'batch'
          ? (compact ??= socket.pack([
              wire,
              typeof snapshot === 'string' ? JSON.parse(snapshot) : payload,
              span.traceId + span.spanId + publisherId,
            ]))
          : peer.traceFrame
            ? (traced ??= socket.pack([
                wire,
                payload,
                { ...span, publisher: publisherId },
              ]))
            : (plain ??= socket.pack([wire, payload]))
      // Mixed peers can have different frame sizes. Validate all formats
      // before writing or enqueuing any part of this publication.
      const mixed = socket.socks.some(
        peer => peer.traceFrame !== socket.socks[0].traceFrame
      )
      if (mixed) {
        // AMP passes binary arguments through verbatim. Share one JSON argument
        // across wire formats so getters and toJSON run only once.
        if (typeof data === 'object' && data !== null && !Buffer.isBuffer(data))
          payload = Buffer.from('j:' + jsonBody(data))
        for (const peer of socket.socks) if (peer.writable) encode(peer)
        drain()
      }
      let sent = false
      for (const peer of socket.socks) {
        if (!peer.writable) continue
        sent = true
        if (!mixed && collecting && peer.traceFrame === 'batch') {
          let queue = batches.get(peer)
          if (!queue)
            batches.set(
              peer,
              (queue = new Publications(socket, peer, publisherId))
            )
          snapshot ??= Buffer.isBuffer(data) ? data : jsonBody(data)
          if (queue.append(wire, snapshot, span)) continue
        }
        peer.write(encode(peer))
      }
      // Preserve Axon validation and pre-bind queueing even without a writer.
      if (!sent) emit(wire, data)
      for (const recorder of recorders)
        recorder.publication('event', topic, span, data)
    }
    return () => {
      drain()
      publisher.sock.emit = emit
    }
  }
  if (component.type === 'sub-emitter' || component.type === 'rep') {
    const stop =
      component.type === 'sub-emitter'
        ? observeSubscriber(component as Subscriber)
        : undefined
    const emit = component.emit
    component.emit = function (topic, ...args) {
      const delivered = emit.call(this, topic, ...args)
      if (delivered && userTopic(topic)) {
        if (component.type === 'rep') {
          for (const recorder of recorders) recorder.remember('handled', topic)
        } else {
          const operation = localName(component, topic)
          for (const recorder of recorders)
            recorder.publication('received', operation, context.getStore())
        }
      }
      return delivered
    }
    return () => {
      stop?.()
      component.emit = emit
    }
  }
  if (component.type !== 'req') return () => {}
  const client = component as Requester
  const { request, sendToPeer, packRequest } = client
  // The request owns its frames array across dispatch and retries. Symbols
  // stay local and never become payload properties or AMP arguments.
  const current = Symbol('trace')
  type State = Partial<Span> & { sent?: Activity }
  type Traced = unknown[] & { [current]?: State }
  client.packRequest = function (data, args, id, peer) {
    const span = (args as Traced)[current]
    if (
      !span?.traceId ||
      !peer.id ||
      this.discovery.nodes[peer.id]?.advertisement.traceFrame !== 'rpc-v1'
    )
      return packRequest.call(this, data, args, id, peer)
    const { traceId, spanId } = span
    if (this.pending > 1) batch(peer)
    return this.sock.pack([{ __coteTrace: { traceId, spanId, data } }, id])
  }
  client.request = function (args, callback, promise) {
    const started = Date.now()
    const parent = context.getStore()
    const trace: State =
      parent || wantsRoot() ? newSpan(origins.get(args[0])) : {}
    ;(args as Traced)[current] = trace
    return request.call(this, args, (...result) => {
      const sent = trace.sent
      if (sent) {
        const time = Date.now()
        const kind =
          result[0] instanceof RemoteError
            ? 'error'
            : result[0] instanceof Error
              ? result[0].message === 'Request timed out.'
                ? 'timeout'
                : 'error'
              : promise && result[0]
                ? 'error'
                : 'reply'
        sent.kind = kind
        sent.ms = time - sent.time
        sent.time = time
        record(sent, result)
      } else if (result[0] instanceof Error) {
        const time = Date.now()
        const timeout = result[0].message === 'Request timed out.'
        record({
          kind: timeout ? 'timeout' : 'error',
          ...trace,
          requestedSubset: args[0].__subset,
          operation: args[0].type,
          time,
          ms: timeout ? Math.max(0, time - started) : undefined,
        })
      }
      if (parent) context.run(parent, callback, ...result)
      else callback(...result)
    })
  }
  client.sendToPeer = function (args, finish) {
    const trace = (args as Traced)[current]
    const previous = trace?.sent
    if (previous) {
      record({ ...previous, kind: 'retry', time: Date.now() })
      trace.sent = undefined
    }
    const value = sendToPeer.call(this, args, finish)
    const requestId = finish.id
    if (trace && requestId && this.sock.callbacks[requestId]) {
      const target = this.sock.callbacks[requestId].sock
      const sent: Activity = {
        traceId: trace.traceId,
        spanId: trace.spanId,
        parentId: trace.parentId,
        client: trace.client,
        kind: 'request',
        operation: args[0].type,
        time: Date.now(),
        peer: target.id,
        requestedSubset: args[0].__subset,
        responderSubset: target.subset,
        requestId,
      }
      trace.sent = sent
      record(sent, args[0])
    }
    return value
  }
  return () => {
    client.packRequest = packRequest
    client.request = request
    client.sendToPeer = sendToPeer
  }
}

export class Telemetry {
  private recorders = new Set<Recorder>()
  private stop?: () => void
  private flushers = new Set<() => void>()
  notifyDrain() {
    for (const flush of this.flushers) flush()
  }
  private connections = new Map<string, () => void>()
  constructor(private component: Component) {}
  connect(node: PeerNode) {
    if (this.connections.has(node.id)) return
    const component = this.component
    const discovery = component.discovery!
    const channel = new axon.PubEmitterSocket()
    // The dashboard channel has its own AMP transport, independent of application frame limits.
    channel.sock.pack = publicationEncoder(0xffffffff)
    channel.sock.set('retry timeout', 0)
    const recorder = new Recorder(
      component.discoveryOptions.monitorPayloads === true &&
        node.advertisement.telemetry === 'payloads',
      node.advertisement.traceAll !== false
    )
    let timer: NodeJS.Timeout
    let flush: () => void
    channel.sock.once('connect', peer => {
      if (this.connections.get(node.id) !== disconnect) return peer.destroy()
      this.recorders.add(recorder)
      this.stop ??= observe(component, this.recorders)
      flush = () => {
        const visible = Object.keys(discovery.nodes)
        const report = recorder.snapshot(discovery.me.id, visible)
        if (component.type === 'rep' || component.type === 'sub-emitter') {
          report.handlers = component
            .eventNames()
            .filter(userTopic)
            .map(topic => localName(component, topic))
        }
        report.draining = !!component.draining
        report.strategy = (
          component.constructor as { strategy?: string }
        ).strategy
        if (component.type === 'sockend')
          report.web = (component as Sockend).webClients()
        channel.emit('telemetry', report)
      }
      this.flushers.add(flush)
      timer = setInterval(flush, 1000)
    })
    channel.sock.once('socket close', () => {
      clearInterval(timer)
      this.flushers.delete(flush)
      if (this.connections.get(node.id) === disconnect)
        this.connections.delete(node.id)
      this.recorders.delete(recorder)
      if (!this.recorders.size) {
        this.stop?.()
        this.stop = undefined
      }
    })
    const disconnect = () => {
      this.connections.delete(node.id)
      channel.close()
    }
    this.connections.set(node.id, disconnect)
    channel.connect(
      node.advertisement.port!,
      component.discoveryOptions.useHostNames ? node.hostName : node.address
    )
  }
  disconnect(id: string) {
    this.connections.get(id)?.()
  }
  close() {
    this.stop?.()
    this.stop = undefined
    for (const disconnect of this.connections.values()) disconnect()
  }
}
