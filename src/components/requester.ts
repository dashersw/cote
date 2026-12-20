import type Discovery from './discovery'
import Component from './component'
import Configurable from './configurable'
import Monitorable, { type Monitoring } from './monitorable'
import type { PeerNode, Callback, Message } from '../types'
import type { Route, Peer } from '../transport'
import type { Advertisement, DiscoveryOptions } from '../types'
import type { RequestSocket } from '../transport'
import { axon } from '../transport'
import protocol from './drain-protocol'
import lifecycle from '../drain'
import matcher from './messages'

type Completion = Callback & { id?: string }
type Frames = [Message, ...unknown[]]

const SUBSET_IDENTIFIER = '__subset'

interface Requester extends Monitoring {}

@Monitorable
@Configurable
class Requester extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare discovery: Discovery
  declare timeout?: number | string
  declare accepts?: (peer: Peer, type: string) => boolean
  declare routeByType: boolean
  declare lazy?: boolean
  declare queued: Map<Completion, Frames>
  declare routes: Map<string, Route>
  declare demand: Map<string, number>
  declare cursors: Map<string, number>
  declare sock: RequestSocket
  constructor(
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.sock.set('retry timeout', 0)
    this.timeout = advertisement.timeout || process.env.COTE_REQUEST_TIMEOUT

    protocol.listen(this.sock)
    this.queued = new Map()
    this.routeByType = advertisement.routeByType === true
    this.lazy = this.routeByType && advertisement.lazy
    this.routes = new Map()
    this.demand = new Map()
    this.cursors = new Map()
    this.sock.on('socket close', peer => {
      for (const callback of Object.values(this.sock.callbacks)) {
        if (callback.sock === peer) callback(new Error('lost connection'))
      }
    })
    this.startDiscovery()
    if (!this.routeByType) return
    this.discovery.on('helloReceived', node => {
      // Only refresh routes admitted by Component's discovery filters.
      const route = this.routes.get(node.id)
      if (route) this.updateRoute(route, node.advertisement)
    })
  }

  selectSocket(peers: Peer[], type: string, subset?: string): Peer {
    if (!this.routeByType) return peers[this.sock.n++ % peers.length]
    if (peers.length === 1) return peers[0]
    const key = JSON.stringify([type, subset])
    const index = (this.cursors.get(key) || 0) % peers.length
    this.cursors.set(key, index + 1)
    return peers[index]
  }

  // Retries keep the original deadline, subset and pending count.
  dispatch(args: Frames, callback: Completion) {
    try {
      return this.sendToPeer(args, callback)
    } catch (error) {
      callback(error)
    }
  }

  sendToPeer(args: Frames, callback: Completion) {
    const subset = args[0][SUBSET_IDENTIFIER]
    const type = args[0].type
    let peers = this.sock.socks.filter(
      peer =>
        peer.id &&
        peer.writable &&
        !peer.drainId &&
        (!subset || peer.subset == subset)
    )
    if (this.routeByType && type) {
      if (this.accepts) peers = peers.filter(peer => this.accepts!(peer, type))
      const known = peers.filter(peer => peer.matches && peer.matches(type))
      peers = known.length ? known : peers.filter(peer => !peer.matches)
    }
    if (!peers.length) {
      this.queued.set(callback, args)
      return
    }

    const peer = this.selectSocket(peers, type, subset)
    const id = this.sock.id()
    let data = args[0]
    const routed = type && peer.matches
    if (subset !== undefined || routed) {
      data = { ...data }
      delete data[SUBSET_IDENTIFIER]
      if (routed) data.__coteRoute = id
    }
    const packet = this.sock.pack([data, ...args.slice(1), id])
    const record = this.trackResponse(peer)
    const reply = (...result: any[]) => {
      if (
        peer.drainId &&
        result[0] &&
        result[0].__coteRejected === peer.drainId
      ) {
        this.dispatch(args, callback)
        return
      }
      if (routed && result[0] && result[0].__coteMiss === id) {
        // The handler may return before the next heartbeat. Even a repeat
        // of the previous advertisement must then refresh this connection.
        peer.route!.initialized = false
        peer.matches = matcher(result[0].messages)
        this.dispatch(args, callback)
        return
      }
      if (record) record(result)
      callback(...result)
    }
    callback.id = id
    reply.sock = peer
    this.sock.callbacks[id] = reply
    peer.write(packet)
    return peer.uuid
  }

  trackResponse(peer: Peer): void | ((result: unknown[]) => void) {}

  onAdded(obj: PeerNode) {
    super.onAdded(obj)

    if (!this.routeByType) return this.connectRoute({ node: obj })
    const route = { node: obj }
    this.routes.set(obj.id, route)
    this.updateRoute(route, obj.advertisement)
  }

  onRemoved(obj: PeerNode) {
    this.routes.delete(obj.id)
  }

  updateRoute(route: Route, advertisement: Advertisement) {
    const messages =
      advertisement.routeByType === true ? advertisement.messages : undefined
    const signature = JSON.stringify(messages)
    if (route.initialized && route.signature === signature) return
    route.initialized = true
    route.signature = signature
    route.matches = matcher(messages)
    const peer = this.sock.socks.find(s => s.id === route.node.id)
    if (peer) {
      peer.matches = route.matches
      this.flushQueue(peer)
    } else {
      this.connectRoute(route)
    }
  }

  connectRoute(route: Route) {
    if (route.connecting) return
    if (
      this.lazy &&
      ![...this.demand.keys()].some(
        type => !route.matches || route.matches(type)
      )
    )
      return
    const obj = route.node
    if (this.sock.socks.some(peer => peer.id === obj.id)) return
    const address = (this.constructor as typeof Requester).useHostNames
      ? obj.hostName
      : obj.address
    route.connecting = true
    this.sock.connect(obj.advertisement.port!, address, peer => {
      route.connecting = false
      if (this.closed) return peer.destroy()
      peer.id = obj.id
      peer.subset = obj.advertisement.subset
      if (this.routeByType) {
        peer.route = route
        peer.matches = route.matches
      }
      this.flushQueue(peer)
    })
  }

  flushQueue(peer: Peer) {
    for (const [callback, args] of [...this.queued]) {
      const subset = args[0][SUBSET_IDENTIFIER]
      if (subset && subset != peer.subset) continue
      this.queued.delete(callback)
      this.dispatch(args, callback)
    }
  }

  // Older @types/cote callers explicitly parameterized the input event.
  send<E extends Message>(request: E): Promise<any>
  send<Result = any>(request: Message): Promise<Result>
  send<E extends Message>(request: E, callback: Callback): string | undefined
  send(...args: Frames) {
    if (typeof args[args.length - 1] === 'function') {
      const callback = args.pop() as Callback
      return this.request(args, callback)
    }
    return new Promise((resolve, reject) => {
      this.request(args, (err, res) => (err ? reject(err) : resolve(res)))
    })
  }

  request(args: Frames, callback: Callback) {
    if (this.draining || this.closed) {
      const error: NodeJS.ErrnoException = new Error(
        'Requester is draining or closed.'
      )
      error.code = 'COTE_DRAINING'
      process.nextTick(callback, error)
      return
    }

    const type = args[0].type
    if (this.lazy) {
      const count = this.demand.get(type) || 0
      this.demand.set(type, count + 1)
      if (!count) {
        for (const route of this.routes.values()) this.connectRoute(route)
      }
    }
    const timeout = args[0].__timeout || this.timeout
    this.pending++
    let timer: NodeJS.Timeout | undefined
    const finish: Completion = (...result: any[]) => {
      clearTimeout(timer)
      if (this.lazy) {
        const remaining = this.demand.get(type)! - 1
        if (remaining) this.demand.set(type, remaining)
        else this.demand.delete(type)
      }
      this.queued.delete(finish)
      delete this.sock.callbacks[finish.id!]
      this.complete()
      callback(...result)
    }
    if (timeout) {
      timer = setTimeout(() => {
        finish(new Error('Request timed out.'))
      }, Number(timeout))
    }
    return this.dispatch(args, finish)
  }

  abortPending() {
    for (const callback of this.queued.keys())
      callback(lifecycle.timeoutError())
    for (const callback of Object.values(this.sock.callbacks))
      callback(lifecycle.timeoutError())
  }

  get type(): 'req' {
    return 'req'
  }
  get oppo(): 'rep' {
    return 'rep'
  }
}

export default Requester
