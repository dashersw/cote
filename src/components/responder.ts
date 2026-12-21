import { install as installFraming } from './framing'
import { announce } from './instance'
import type { Message } from './messages'
import type { DiscoveryOptions, PeerNode } from './discovery'
import Component, { type Advertisement, type Callback } from './component'
import Configurable from './configurable'
import type { Transport } from '../transport'
import protocol from './drain-protocol'
import { install as installErrorReplies } from './error-protocol'
import uuid from '../id'
import { axon } from '../transport'

type Listener = ((...args: any[]) => any) & {
  _origin?: Callback
  listener?: Callback
}

import colors from 'colors'

export type Handler = (request: Message, reply: Callback) => unknown

// Axon treats falsy replies as success and trailing functions as write
// callbacks. JSON also turns non-finite numbers into null.
function handlerFailure(reason: unknown) {
  return !reason ||
    typeof reason === 'function' ||
    (typeof reason === 'number' && !Number.isFinite(reason))
    ? new Error('Handler failed without a usable error')
    : reason
}

// A failed write of the original reply stays failed even if we can
// notify the requester. A large correlation ID can exhaust the limit too.
function fallback(reply: Callback, value: unknown, finish?: Callback) {
  const failed = () => finish?.(false)
  try {
    return reply(value, failed)
  } catch {
    failed()
    return false
  }
}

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
    installFraming(this.sock)
    installErrorReplies(
      this.sock,
      this.discoveryOptions.sendErrorStack === true
    )
    this.acks = new Map()
    this.routeByType = advertisement.routeByType === true
    this.updateMessages()
    this.sock.on('connect', peer => {
      if (this.draining) protocol.notify(this, peer)
    })
    this.advertisement.instanceFrame = true
    this.sock.on('bind', () => {
      this.startDiscovery()
      if (this.discovery) announce(this.sock, this.discovery.me.id)
    })

    this.sock.on('message', this.receive.bind(this))
    this.bindSocket()
  }

  receive(req: Message, cb: Callback) {
    if (!req.type) return this.control(req, cb)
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
        try {
          cb({ __coteMiss: routeId, messages: this.advertisement.messages })
        } catch {
          // Keep the rejection correlated. Discovery refreshes the full list.
          fallback(cb, { __coteMiss: routeId, messages: [], partial: true })
        }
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
    const respond = (...args: any[]) => {
      if (replied) return false
      replied = true
      const onWrite = typeof args[args.length - 1] === 'function' && args.pop()
      const finish = (written: boolean) => {
        this.complete()
        if (onWrite) onWrite(written)
      }
      try {
        return cb(...args, finish)
      } catch {
        // Axon packs synchronously before writing. Never echo the failed payload.
        const error = new Error('Response serialization failed')
        delete error.stack
        return fallback(cb, error, finish)
      }
    }
    try {
      this.emit(req.type, req, respond)
    } catch (error) {
      if (replied) throw error
      respond(handlerFailure(error))
    }
  }

  control(req: Message, cb: Callback) {
    this.acks.get(req.__coteDrainAck)?.()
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
    // Ordinary on() callbacks have always been invoked without a receiver.
    super._on(type, this.wrapHandler(listener), false)
  }

  wrapHandler(listener: Listener, receiver?: Responder): Listener {
    const wrapped: Listener = (...args: any[]) => {
      const rv = listener.apply(receiver, args)
      if (this.event.startsWith('cote:')) return
      if (rv && typeof rv.then === 'function') {
        const cb = args.pop()
        rv.then((val: unknown) => cb(null, val)).catch((reason: unknown) =>
          cb(handlerFailure(reason))
        )
      }
    }
    wrapped.listener = listener
    wrapped._origin = listener._origin || listener
    return wrapped
  }

  // Non-routed once, many and prependListener used EventEmitter2's receiver.
  // Routed handlers historically shared on()'s unbound convention.
  _on(type: string, listener: Listener, prepend?: boolean, options?: unknown) {
    const wrapped = this.wrapHandler(
      listener,
      this.routeByType ? undefined : this
    )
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
