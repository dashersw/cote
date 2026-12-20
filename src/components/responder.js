const protocol = require('./drain-protocol')
const uuid = require('../id')
const axon = require('@dashersw/axon')
const Configurable = require('./configurable')
const Component = require('./component')

require('colors')

module.exports = class Responder extends Configurable(Component) {
  constructor(advertisement, discoveryOptions) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.acks = new Map()
    this.routeByType = advertisement.routeByType === true
    this.updateMessages()
    this.sock.on('connect', peer => {
      if (this.draining) protocol.notify(this, peer)
    })
    this.sock.on('bind', () => this.startDiscovery())

    this.sock.on('message', (req, cb) => {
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
        this.discovery.log([
          this.advertisement.name,
          '>',
          `No listeners found for event: ${req.type}`.yellow,
        ])
        return
      }
      this.pending++
      let replied = false
      this.emit(req.type, req, (...args) => {
        if (replied) return false
        replied = true
        const onWrite =
          typeof args[args.length - 1] === 'function' && args.pop()
        return cb(...args, written => {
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

  on(type, listener) {
    if (this.routeByType) return super.on(type, listener)
    super.on(type, this.wrapHandler(listener))
  }

  wrapHandler(listener) {
    return (...args) => {
      const rv = listener(...args)
      if (this.event.startsWith('cote:')) return
      if (rv && typeof rv.then === 'function') {
        const cb = args.pop()
        rv.then(val => cb(null, val)).catch(cb)
      }
    }
  }

  // EventEmitter2 funnels on, once, many and prependListener through _on.
  _on(type, listener, prepend, options) {
    if (!this.routeByType) return super._on(type, listener, prepend, options)
    const wrapped = this.wrapHandler(listener)
    wrapped.listener = listener
    wrapped._origin = listener._origin || listener
    const result = super._on(type, wrapped, prepend, options)
    this.updateMessages()
    return result
  }

  off(type, listener) {
    super.off(type, listener)
    this.updateMessages()
    return this
  }

  removeListener(type, listener) {
    return this.off(type, listener)
  }

  removeAllListeners(type) {
    super.removeAllListeners(type)
    this.updateMessages()
    return this
  }

  get type() {
    return 'rep'
  }

  get oppo() {
    return 'req'
  }
}
