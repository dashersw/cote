import { compactReader, install as installFraming } from './framing'
import { checkFirstFrame, verify } from './instance'
import type { DiscoveryOptions, PeerNode } from './discovery'
import type Discovery from './discovery'
import Component, { type Advertisement, type Callback } from './component'
import Configurable from './configurable'
import Monitorable, { type Monitoring } from './monitorable'
import type { SubSocket } from '../transport'
import { axon, connectPeer } from '../transport'

import colors from 'colors'

interface Subscriber extends Monitoring {
  on(
    type: 'cote:added' | 'cote:removed',
    listener: (node: PeerNode) => void
  ): this
  on<T = any>(
    type: string | string[],
    listener: (event: T, ...args: any[]) => void
  ): this
}

@Monitorable
@Configurable
class Subscriber extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare discovery: Discovery
  declare sock: SubSocket
  constructor(
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    super(advertisement, discoveryOptions)

    this.startDiscovery()

    this.sock = new axon.types[this.type]()
    installFraming(this.sock.sock)
    this.sock.sock.set('retry timeout', 0)
    const decode = this.sock.sock.onmessage
    this.sock.sock.onmessage = peer =>
      compactReader(this.sock, decode.call(this.sock.sock, peer))
    checkFirstFrame(this.sock.sock)

    this.advertisement.subscribesTo = this.advertisement.subscribesTo || ['*']

    this.advertisement.subscribesTo.forEach(topic => {
      let namespace = ''
      if (this.advertisement.namespace) {
        namespace = this.advertisement.namespace + '::'
      }

      topic = 'message::' + namespace + topic

      const local = topic.slice(9)
      this.sock.on(topic, (...args) => {
        if (this.draining || this.closed) return
        const name = args.length === 1 ? local : namespace + args[0]
        if (
          this.discoveryOptions.logUnknownEvents &&
          !this.hasListeners(name)
        ) {
          this.discovery.log([
            this.advertisement.name,
            '>',
            colors.yellow(`No listeners found for event: ${name}`),
          ])
        }
        if (args.length === 2) this.emit(name, args[1])
        else if (args.length === 1) this.emit(name, args[0])
        else this.emit(name, ...args.slice(1))
      })
    })
  }

  onAdded(obj: PeerNode) {
    super.onAdded(obj)

    const address = (this.constructor as typeof Subscriber).useHostNames
      ? obj.hostName
      : obj.address

    // A replacement may reuse the address before the previous FIN is read.
    const alreadyConnected = this.sock.sock.socks.some(
      s =>
        ((this.constructor as typeof Subscriber).useHostNames
          ? s._host == obj.hostName
          : s.remoteAddress == address) &&
        s.remotePort == obj.advertisement.port &&
        s.id === obj.id
    )

    if (alreadyConnected) return

    connectPeer(
      this.sock,
      obj.advertisement.port!,
      address,
      () => this.disconnected.add(obj),
      peer => {
        if (this.closed || this.discovery.isRetired(obj)) return peer.destroy()
        peer.once('close', () => this.disconnected.add(obj))
        verify(this.sock.sock, peer, obj, () => {
          peer.id = obj.id
          this.sock.sock.emit('identified', peer)
        })
      }
    )
  }

  // All EventEmitter2 registration methods pass through _on, including once.
  _on(type: string, listener: Callback, prepend?: boolean, options?: unknown) {
    const result = super._on(
      this.formatTypeWithNamespace(type),
      listener,
      prepend,
      options
    )
    // Objectified handles call our public off() with their stored topic.
    if (result !== this) result.event = type
    return result
  }

  off(type: string, listener: Callback) {
    return super.off(this.formatTypeWithNamespace(type), listener)
  }

  removeListener(type: string, listener: Callback) {
    return this.off(type, listener)
  }

  removeAllListeners(type?: string) {
    return super.removeAllListeners(
      type === undefined ? undefined : this.formatTypeWithNamespace(type)
    )
  }

  formatTypeWithNamespace(type: string | string[]) {
    if (Array.isArray(type)) type = type.join('::')
    const { namespace } = this.advertisement
    if (!namespace || type === 'cote:added' || type === 'cote:removed')
      return type
    return namespace + '::' + type
  }

  get type(): 'sub-emitter' {
    return 'sub-emitter'
  }

  get oppo(): 'pub-emitter' {
    return 'pub-emitter'
  }
}

export default Subscriber
