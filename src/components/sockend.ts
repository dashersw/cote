import type { DiscoveryOptions } from './discovery'
import type { Message } from './messages'
import type Discovery from './discovery'
import Component, { type Advertisement, type Callback } from './component'
import Configurable from './configurable'
import type { Server, Socket } from 'socket.io'
import Subscriber from './subscriber'
import Requester from './requester'

// Socket.IO reserves these names for its own connection lifecycle.
const reservedEvents = new Set([
  'connect',
  'connect_error',
  'disconnect',
  'disconnecting',
  'newListener',
  'removeListener',
])

function connected(
  sockets: Map<string, BridgeSocket> | Record<string, BridgeSocket>
) {
  return sockets instanceof Map ? sockets.values() : Object.values(sockets)
}

export interface BridgeSocket {
  removeListener(event: string, listener: Callback): unknown
  on(event: string, listener: Callback): unknown
}

// The server determines the event maps and socket.data visible to transforms.
interface LegacyEmitter {
  emit(event: string, data: unknown): unknown
}
interface LegacyServer {
  of(namespace: string): LegacyEmitter & {
    sockets: Record<string, BridgeSocket>
    on(event: 'connection', handler: (socket: BridgeSocket) => void): unknown
    removeListener(
      event: 'connection',
      handler: (socket: BridgeSocket) => void
    ): unknown
    to(room: string): LegacyEmitter
  }
}
export type AnyServer = Server<any, any, any, any> | LegacyServer
type Client<S extends AnyServer> =
  S extends Server<infer In, infer Out, infer Between, infer Data>
    ? Socket<In, Out, Between, Data>
    : S extends {
          of(name: string): { sockets: Record<string, infer LegacyClient> }
        }
      ? LegacyClient
      : never
@Configurable
class Sockend<S extends AnyServer = Server> extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare discovery: Discovery
  private readonly web = new Map<string, () => Iterable<BridgeSocket>>()
  private readonly clientNumbers = new WeakMap<BridgeSocket, number>()
  private nextClient = 1

  clientNumber(socket: BridgeSocket) {
    if (!this.clientNumbers.has(socket))
      this.clientNumbers.set(socket, this.nextClient++)
    return this.clientNumbers.get(socket)!
  }
  // Only sampled by connected monitors. Never expose socket IDs or handshake data.
  webClients() {
    return Array.from(this.web, ([namespace, sockets]) => {
      const clients: number[] = []
      let count = 0
      for (const socket of sockets()) {
        count++
        if (clients.length === 20) continue
        clients.push(this.clientNumber(socket))
      }
      return { namespace, count, clients }
    })
  }
  declare requesterTransformators: Array<
    (data: Message, socket: Client<S>) => void
  >
  constructor(
    io: S,
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    const originalKey = advertisement.key
    super(advertisement, discoveryOptions)

    this.requesterTransformators = []

    this.startDiscovery()

    const cleanup: Array<() => void> = []
    this.cleanup = () => {
      for (const dispose of cleanup) dispose()
    }
    const namespaces = new Map<string, (topics: string[]) => void>()

    this.discovery.on('added', obj => {
      if (this.draining || this.closed) return
      if (obj.advertisement.axon_type != 'rep') return
      if (obj.advertisement.key != this.advertisement.key) return
      if (!Array.isArray(obj.advertisement.respondsTo)) return

      const namespace = obj.advertisement.namespace
      if (
        advertisement.routeByType &&
        advertisement.namespace &&
        namespace !== advertisement.namespace
      )
        return
      const normalizedNamespace = namespace || ''

      const extend = namespaces.get(normalizedNamespace)
      if (extend) {
        if (advertisement.routeByType) extend(obj.advertisement.respondsTo)
        return
      }
      obj.namespace = namespace

      const requester = new Requester(
        {
          name: 'sockendReq',
          gateway: this.discovery.me.id,
          routeByType: advertisement.routeByType,
          namespace,
          key: originalKey,
        },
        discoveryOptions
      )
      cleanup.push(() => requester.close())
      obj.requester = requester

      if (advertisement.routeByType) {
        requester.accepts = (peer, type) =>
          peer.route!.node.advertisement.respondsTo!.includes(type)
      }
      const originalRequestOnAdded = requester.onAdded.bind(requester)
      requester.onAdded = obj => {
        if (!Array.isArray(obj.advertisement.respondsTo)) return
        originalRequestOnAdded(obj)
      }

      const topics = new Set(obj.advertisement.respondsTo)
      const listeners = new WeakMap<BridgeSocket, Map<string, Callback>>()
      const attach = (socket: BridgeSocket) => {
        // An earlier connection listener can close the bridge during dispatch.
        if (this.closed || this.draining) return
        let handlers = listeners.get(socket)
        if (!handlers) {
          handlers = new Map()
          listeners.set(socket, handlers)
        }
        for (const topic of topics) {
          if (handlers.has(topic)) continue
          const handle: Callback = (data, cb) => {
            if (typeof data == 'function' && typeof cb == 'undefined') {
              cb = data
              data = {}
            }

            if (this.draining || this.closed) {
              if (typeof cb === 'function') cb({ code: 'COTE_DRAINING' })
              return
            }
            if (data == null || typeof data !== 'object') data = {}
            data.type = topic

            this.requesterTransformators.forEach(transFn =>
              transFn(data, socket as Client<S>)
            )

            requester.send(data, typeof cb === 'function' ? cb : () => {})
          }
          handlers.set(topic, handle)
          socket.on(topic, handle)
        }
      }
      obj.requesterSocketHandler = attach

      let server = io.of('/')
      if (namespace) server = io.of('/' + namespace)
      server.on('connection', obj.requesterSocketHandler)

      // Socket.IO 2 stores connected sockets by ID. Versions 3+ use a Map.
      const clients = () => connected(server.sockets)
      this.web.set('/' + normalizedNamespace, clients)
      for (const socket of clients()) {
        obj.requesterSocketHandler(socket)
      }
      namespaces.set(normalizedNamespace, added => {
        for (const topic of added) topics.add(topic)
        for (const socket of clients()) attach(socket)
      })
      cleanup.push(() => {
        server.removeListener('connection', attach)
        for (const socket of clients()) {
          const handlers = listeners.get(socket)
          if (!handlers) continue
          for (const [topic, handle] of handlers)
            socket.removeListener(topic, handle)
        }
      })
    })

    const publisherNamespaces: Record<string, boolean> = {}

    this.discovery.on('added', obj => {
      if (this.draining || this.closed) return
      if (obj.advertisement.axon_type != 'pub-emitter') return
      if (obj.advertisement.broadcasts?.length === 0) return
      if (obj.advertisement.key != this.advertisement.key) return

      const namespace = obj.advertisement.namespace
      if (
        advertisement.routeByType &&
        advertisement.namespace &&
        namespace !== advertisement.namespace
      )
        return
      const normalizedNamespace = namespace || ''

      // Each exposure list needs its own subscriber so one service cannot
      // expose another service's private events in the same namespace.
      const broadcasts = JSON.stringify(obj.advertisement.broadcasts)
      const group = JSON.stringify([normalizedNamespace, broadcasts])
      if (publisherNamespaces[group]) return
      publisherNamespaces[group] = true
      obj.namespace = namespace

      const subscriber = new Subscriber(
        {
          name: 'sockendSub',
          gateway: this.discovery.me.id,
          namespace: namespace,
          key: originalKey,
          subscribesTo: obj.advertisement.broadcasts,
        },
        discoveryOptions
      )

      const connect = subscriber.onAdded.bind(subscriber)
      subscriber.onAdded = node => {
        if (JSON.stringify(node.advertisement.broadcasts) !== broadcasts) return
        connect(node)
      }
      const path = '/' + normalizedNamespace
      this.web.set(path, () => {
        const sockets = io.of(path).sockets
        return connected(sockets)
      })

      cleanup.push(() => subscriber.close())
      obj.subscriber = subscriber

      subscriber.on('**', function (this: Subscriber, data) {
        if (this.event == 'cote:added' || this.event == 'cote:removed') return

        let topic: string | string[] = this.event.split('::')
        let namespace = ''
        if (topic.length > 1) {
          namespace += '/' + topic[0]
          topic = topic.slice(1)
        }
        topic = topic.join('')

        const emitter = io.of(namespace)
        if (reservedEvents.has(topic) && emitter.sockets instanceof Map) return
        if (data?.__room) {
          data.__rooms = new Set(data.__rooms || [])
          data.__rooms.add(data.__room)
          delete data.__room
        }
        if (data?.__rooms) {
          const rooms = data.__rooms
          delete data.__rooms
          rooms.forEach((room: string) => {
            emitter.to(room).emit(topic, data)
          })
        } else {
          emitter.emit(topic, data)
        }
      })
    })
  }

  get type() {
    return 'sockend'
  }
}

export default Sockend
