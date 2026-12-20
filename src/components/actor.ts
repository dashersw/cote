import type {
  Advertisement,
  ActorOptions,
  DiscoveryOptions,
  Handler,
  Message,
  Callback,
} from '../types'
import Requester from './requester'
import Responder from './responder'

import Publisher from './publisher'
import Subscriber from './subscriber'
import Sockend, { type AnyServer } from './sockend'

// Components mutate their advertisements. Never share an advertisement
// between them, even when they use the same key and namespace.
class Actor {
  declare options: Advertisement
  declare discoveryOptions: DiscoveryOptions
  declare disposed?: boolean
  declare requester?: Requester
  declare responder?: Responder
  private output?: Publisher
  declare subscriber?: Subscriber
  private bridge?: Sockend<any>
  private server?: AnyServer
  constructor(
    advertisement: ActorOptions = {},
    discoveryOptions: DiscoveryOptions = {}
  ) {
    this.options = { name: 'Actor', ...advertisement, routeByType: true }
    this.discoveryOptions = discoveryOptions
  }

  get closed() {
    return Boolean(
      this.disposed ||
      this.output?.closed ||
      this.subscriber?.closed ||
      this.bridge?.closed ||
      (this.requester && this.requester.closed) ||
      (this.responder && this.responder.closed)
    )
  }

  on(type: string, handler: Handler) {
    if (this.closed) throw new Error('Instance is closed.')
    if (!this.responder) {
      this.responder = new Responder({ ...this.options }, this.discoveryOptions)
    }
    this.responder.on(type, handler)
    return this
  }

  off(type: string, handler: Handler) {
    if (this.responder) this.responder.off(type, handler)
    return this
  }

  send(type: string | Message, data?: object, callback?: Callback) {
    if (typeof data === 'function') {
      callback = data as Callback
      data = undefined
    }
    if (this.closed) {
      const error = Object.assign(new Error('Instance is closed.'), {
        code: 'COTE_DRAINING',
      })
      if (callback) return process.nextTick(callback, error)
      return Promise.reject(error)
    }
    if (!this.requester) {
      this.requester = new Requester(
        { lazy: true, ...this.options },
        this.discoveryOptions
      )
    }
    const request = typeof type === 'string' ? { ...data, type } : type
    return callback
      ? this.requester.send(request, callback)
      : this.requester.send(request)
  }

  get publisher() {
    if (this.closed) throw new Error('Instance is closed.')
    return (this.output ??= new Publisher(
      { broadcasts: [], ...this.options },
      this.discoveryOptions
    ))
  }

  publish(topic: string, data?: unknown) {
    this.publisher.publish(topic, data)
  }

  subscribe(topic: string, handler: Callback) {
    if (this.closed) throw new Error('Instance is closed.')
    this.subscriber ??= new Subscriber(
      { ...this.options },
      this.discoveryOptions
    )
    this.subscriber.on(topic, handler)
    return this
  }

  unsubscribe(topic: string, handler: Callback) {
    this.subscriber?.off(topic, handler)
    return this
  }

  sockend<S extends AnyServer>(io: S): Sockend<S> {
    if (this.closed) throw new Error('Instance is closed.')
    if (this.server && this.server !== io)
      throw new Error('Instance already has a Socket.IO server.')
    this.bridge ??= new Sockend(io, { ...this.options }, this.discoveryOptions)
    this.server = io
    return this.bridge
  }

  close() {
    this.bridge?.close()
    this.output?.close()
    this.subscriber?.close()
    this.disposed = true
    if (this.responder) this.responder.close()
    if (this.requester) this.requester.close()
  }
}

export default Actor
