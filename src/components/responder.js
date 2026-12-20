const protocol = require('./drain-protocol')
const uuid = require('uuid')
const axon = require('@dashersw/axon')
const Configurable = require('./configurable')
const Component = require('./component')

// eslint-disable-next-line
const colors = require('colors')

module.exports = class Responder extends Configurable(Component) {
  constructor(advertisement, discoveryOptions) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.acks = new Map()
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

      if (!this.listeners(req.type).length) {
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
    this.drainId = uuid.v4()
    if (this.sock.server) this.sock.server.close()
    for (const peer of this.sock.socks) protocol.notify(this, peer)
  }

  on(type, listener) {
    super.on(type, (...args) => {
      const rv = listener(...args)

      if (this.event.startsWith('cote:')) return

      if (rv && typeof rv.then == 'function') {
        const cb = args.pop()
        rv.then(val => cb(null, val)).catch(cb)
      }
    })
  }

  get type() {
    return 'rep'
  }

  get oppo() {
    return 'req'
  }
}
