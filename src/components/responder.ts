import Component from './component'
import Configurable from './configurable'
import type { Callback, Message, PeerNode } from '../types'
import type { Advertisement, DiscoveryOptions } from '../types'
import type { Transport } from '../transport'
import protocol from './drain-protocol'
import uuid from '../id'
import { axon } from '../transport'

type Listener = ((...args: any[]) => any) & {
  _origin?: Callback
  listener?: Callback
}

import colors from 'colors'

@Configurable
class Responder extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare routeByType: boolean
  declare drainId?: string
  declare acks: Map<string, () => void>
  declare sock: Transport
  constructor(
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.acks = new Map()
    this.routeByType = advertisement.routeByType === true
    this.updateMessages()
    this.sock.on('connect', peer => {
      if (this.draining) protocol.notify(this, peer)
    })
    this.sock.on('bind', () => this.startDiscovery())

    this.sock.on('message', (req: Message, cb: Callback) => {
      if (!req.type) {
        const ack = this.acks.get(req.__coteDrainAck)
        if (ack) ack()
        return
      }

      if (this.draining) {
        this.pending++
        cb({ __coteRejected: this.drainId }, () => this.complete())
        return
      }

      const routeId = this.routeByType && req.__coteRoute
      if (routeId) delete req.__coteRoute
      if (!this.listeners(req.type).length) {
        // A handler can disappear between a heartbeat and dispatch. Only
        // reject before execution, and correlate the rejection to this call.
        if (routeId) {
          cb({ __coteMiss: routeId, messages: this.advertisement.messages })
          return
        }
        if (!this.discoveryOptions.logUnknownEvents) return
        this.discovery?.log([
          this.advertisement.name,
          '>',
          colors.yellow(`No listeners found for event: ${req.type}`),
        ])
        return
      }
      this.pending++
      let replied = false
      this.emit(req.type, req, (...args: any[]) => {
        if (replied) return false
        replied = true
        const onWrite =
          typeof args[args.length - 1] === 'function' && args.pop()
        return cb(...args, (written: boolean) => {
          this.complete()
          if (onWrite) onWrite(written)
        })
      })
    })

    this.bindSocket()
  }

  beginDrain() {
    if (this.draining) return
    super.beginDrain()
    this.drainId = uuid()
    if (this.sock.server) this.sock.server.close()
    for (const peer of this.sock.socks) protocol.notify(this, peer)
  }

  updateMessages() {
    if (!this.routeByType) return
    const names = this.eventNames().filter(name => !name.startsWith('cote:'))
    const messages = [...new Set(names)]
    this.advertisement.messages = messages
    if (this.discovery && !this.draining && !this.closed) {
      this.discovery.advertisement.messages = messages
      this.discovery.hello()
    }
  }

  on(
    type: 'cote:added' | 'cote:removed',
    listener: (node: PeerNode) => void
  ): this | void
  on<T extends Message = Message>(
    type: string | string[],
    listener: (event: T, reply: Callback) => unknown
  ): this | void
  on(type: string | string[], listener: Listener) {
    if (Array.isArray(type)) type = type.join('::')
    if (this.routeByType) return super.on(type, listener)
    super.on(type, listener)
  }

  wrapHandler(listener: Listener): Listener {
    return (...args: any[]) => {
      const rv = listener(...args)
      if (this.event.startsWith('cote:')) return
      if (rv && typeof rv.then === 'function') {
        const cb = args.pop()
        rv.then((val: unknown) => cb(null, val)).catch(cb)
      }
    }
  }

  // EventEmitter2 funnels on, once, many and prependListener through _on.
  _on(type: string, listener: Listener, prepend?: boolean, options?: unknown) {
    const wrapped = this.wrapHandler(listener)
    wrapped.listener = listener
    wrapped._origin = listener._origin || listener
    const result = super._on(type, wrapped, prepend, options)
    this.updateMessages()
    return result
  }

  off(type: string, listener: Listener) {
    super.off(type, listener)
    this.updateMessages()
    return this
  }

  removeListener(type: string, listener: Listener) {
    return this.off(type, listener)
  }

  removeAllListeners(type?: string) {
    super.removeAllListeners(type)
    this.updateMessages()
    return this
  }

  get type(): 'rep' {
    return 'rep'
  }

  get oppo(): 'req' {
    return 'req'
  }
}

export default Responder
