import type Discovery from './discovery'
import Component from './component'
import Configurable from './configurable'
import Monitorable, { type Monitoring } from './monitorable'
import type { PeerNode, Callback } from '../types'
import type { Advertisement, DiscoveryOptions } from '../types'
import type { SubSocket } from '../transport'
import { axon } from '../transport'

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
    this.sock.sock.set('retry timeout', 0)

    this.advertisement.subscribesTo = this.advertisement.subscribesTo || ['*']

    this.advertisement.subscribesTo.forEach(topic => {
      let namespace = ''
      if (this.advertisement.namespace) {
        namespace = this.advertisement.namespace + '::'
      }

      topic = 'message::' + namespace + topic

      ;(topic => {
        this.sock.on(topic, (...args) => {
          if (this.draining || this.closed) return
          if (args.length == 1) {
            args.unshift(topic.substr(9))
          } else {
            args[0] = namespace + args[0]
          }

          if (
            this.listeners(args[0]).length === 0 &&
            this.discoveryOptions.logUnknownEvents
          ) {
            this.discovery.log([
              this.advertisement.name,
              '>',
              colors.yellow(`No listeners found for event: ${args[0]}`),
            ])
          }

          this.emit(...(args as [string, ...unknown[]]))
        })
      })(topic)
    })
  }

  onAdded(obj: PeerNode) {
    super.onAdded(obj)

    const address = (this.constructor as typeof Subscriber).useHostNames
      ? obj.hostName
      : obj.address

    const alreadyConnected = this.sock.sock.socks.some(
      s =>
        ((this.constructor as typeof Subscriber).useHostNames
          ? s._host == obj.hostName
          : s.remoteAddress == address) &&
        s.remotePort == obj.advertisement.port
    )

    if (alreadyConnected) return

    this.sock.connect(obj.advertisement.port!, address)
  }

  // All EventEmitter2 registration methods pass through _on, including once.
  _on(type: string, listener: Callback, prepend?: boolean, options?: unknown) {
    return super._on(
      this.formatTypeWithNamespace(type),
      listener,
      prepend,
      options
    )
  }

  off(type: string, listener: Callback) {
    // EventEmitter2's objectified handles pass the already qualified
    // event back to off(). A user topic can also start with the namespace.
    const namespace = this.advertisement.namespace
    if (
      namespace &&
      typeof type === 'string' &&
      type.startsWith(namespace + '::') &&
      this.listeners(type).includes(listener)
    ) {
      return super.off(type, listener)
    }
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
