import { install as installFraming } from './framing'
import { checkFirstFrame, verify } from './instance'
import type { DiscoveryOptions, PeerNode } from './discovery'
import type Discovery from './discovery'
import Component, { type Advertisement, type Callback } from './component'
import Configurable from './configurable'
import Monitorable, { type Monitoring } from './monitorable'
import type { Route, Peer } from '../transport'
import type { RequestSocket } from '../transport'
import { axon, connectPeer } from '../transport'
import protocol from './drain-protocol'
import lifecycle from '../drain'
import matcher, { type Message } from './messages'

type Completion = Callback & { id?: string }
type Frames = [Message, ...unknown[]]

const SUBSET_IDENTIFIER = '__subset'

interface Requester extends Monitoring {}

@Monitorable
@Configurable
class Requester extends Component {
  static readonly strategy: string = 'Round robin'

  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare discovery: Discovery
  declare timeout?: number | string
  declare accepts?: (peer: Peer, type: string) => boolean
  declare routeByType: boolean
  declare lazy?: boolean
  private retryDial = false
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
    installFraming(this.sock)
    this.sock.set('retry timeout', 0)
    this.timeout = advertisement.timeout || process.env.COTE_REQUEST_TIMEOUT

    protocol.listen(this.sock)
    checkFirstFrame(this.sock)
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
    const sockets = this.sock.socks
    const eligible = (peer: Peer) =>
      peer.id &&
      peer.writable &&
      !peer.drainId &&
      (!subset || peer.subset == subset)
    let peers =
      sockets.length === 1 && eligible(sockets[0])
        ? sockets
        : sockets.filter(eligible)
    if (this.routeByType && type) {
      if (this.accepts) peers = peers.filter(peer => this.accepts!(peer, type))
      const known = peers.filter(
        peer => peer.matches && peer.matches(type) && !peer.missed?.has(type)
      )
      peers = known.length
        ? known
        : peers.filter(peer => !peer.matches && !peer.missed?.has(type))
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
    const packet = this.packRequest(data, args, id, peer)
    const record = this.trackResponse(peer)
    const reply = (...result: any[]) => {
      if (
        peer.drainId &&
        result[0] &&
        result[0].__coteRejected === peer.drainId
      ) {
        record?.(result, true)
        this.dispatch(args, callback)
        return
      }
      if (routed && result[0] && result[0].__coteMiss === id) {
        // The handler may return before the next heartbeat. Even a repeat
        // of the previous advertisement must then refresh this connection.
        peer.route!.initialized = false
        // A stale full advertisement can still claim the rejected operation.
        peer.missed ??= new Set()
        peer.missed.add(type)
        if (!result[0].partial) peer.matches = matcher(result[0].messages)
        record?.(result, true)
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

  packRequest(data: Message, args: Frames, id: string, peer: Peer) {
    return this.sock.pack(
      args.length === 1 ? [data, id] : [data, ...args.slice(1), id]
    )
  }

  trackResponse(
    peer: Peer
  ): void | ((result: unknown[], rejected?: boolean) => void) {}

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
      peer.missed = undefined
      peer.matches = route.matches
      this.flushQueue(peer)
    } else {
      this.connectRoute(route)
    }
  }

  connectRoute(route: Route) {
    if (route.connecting || this.discovery.isRetired(route.node)) return
    if (
      this.lazy &&
      ![...this.demand.keys()].some(
        type => !route.matches || route.matches(type)
      )
    )
      return
    const obj = route.node
    if (
      this.sock.socks.some(peer => peer.id === obj.id || peer.route === route)
    )
      return
    const address = (this.constructor as typeof Requester).useHostNames
      ? obj.hostName
      : obj.address
    this.disconnected.delete(obj)
    route.connecting = true
    connectPeer(
      this.sock,
      obj.advertisement.port!,
      address,
      () => {
        this.disconnected.add(obj)
        this.retryDial = true
        route.connecting = false
      },
      peer => {
        route.connecting = false
        if (this.closed || this.discovery.isRetired(obj)) return peer.destroy()
        peer.once('close', () => {
          if (!peer.drainId) this.disconnected.add(obj)
        })
        if (this.routeByType) peer.route = route
        verify(this.sock, peer, obj, () => {
          peer.id = obj.id
          peer.subset = obj.advertisement.subset
          if (this.routeByType) peer.matches = route.matches
          this.flushQueue(peer)
        })
      }
    )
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
      this.request(args, (err, res) => (err ? reject(err) : resolve(res)), true)
    })
  }

  request(args: Frames, callback: Callback, _promise = false) {
    if (this.draining || this.closed) {
      const error: NodeJS.ErrnoException = new Error(
        'Requester is draining or closed.'
      )
      error.code = 'COTE_DRAINING'
      process.nextTick(callback, error)
      return
    }

    const type = args[0].type
    const timeout = args[0].__timeout || this.timeout
    this.pending++
    let timer: NodeJS.Timeout | undefined
    const finish: Completion = (...result: any[]) => {
      if (timer) clearTimeout(timer)
      if (this.lazy) {
        const remaining = this.demand.get(type)! - 1
        if (remaining) this.demand.set(type, remaining)
        else this.demand.delete(type)
      }
      if (this.queued.size) this.queued.delete(finish)
      if (finish.id && this.sock.callbacks[finish.id])
        delete this.sock.callbacks[finish.id]
      this.complete()
      callback(...result)
    }
    if (this.lazy) {
      const count = this.demand.get(type) || 0
      this.demand.set(type, count + 1)
      // A refused connection can leave earlier calls queued for this type.
      if (!count || this.retryDial) {
        this.retryDial = false
        try {
          for (const route of this.routes.values()) this.connectRoute(route)
        } catch (error) {
          finish(error)
          return
        }
      }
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
