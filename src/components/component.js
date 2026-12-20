const EventEmitter = require('eventemitter2').EventEmitter2
const portfinder = require('portfinder')
const lifecycle = require('../drain')
const Discovery = require('./discovery')

// Concurrent portfinder scans can chase one another across interfaces on
// Linux. Start the next scan only after the previous component calls bind.
const scans = []
function findPort(options, callback) {
  function scan() {
    portfinder.getPort(options, (err, port) => {
      try {
        callback(err, port)
      } finally {
        scans.shift()
        if (scans.length) scans[0]()
      }
    })
  }
  if (scans.push(scan) === 1) scan()
}

module.exports = class Component extends EventEmitter {
  constructor(advertisement, discoveryOptions = {}) {
    super({
      wildcard: true, // should the event emitter use wildcards.
      delimiter: '::', // the delimiter used to segment namespaces, defaults to `.`.
      newListener: false, // if you want to emit the newListener event set to true.
      maxListeners: 2000, // the max number of listeners that can be assigned to an event, defaults to 10.
    })

    lifecycle.register(this)
    this.pending = 0
    advertisement.key =
      this.constructor.environment + '$$' + (advertisement.key || '')

    this.advertisement = advertisement
    this.advertisement.axon_type = this.type

    this.discoveryOptions = { ...Discovery.defaults, ...discoveryOptions }
    this.discoveryOptions.address = this.discoveryOptions.address || '0.0.0.0'
  }

  bindSocket(port = this.advertisement.port) {
    const host = this.discoveryOptions.address
    findPort({ host, port }, (err, available) => {
      if (this.closed || this.draining) return
      if (err) throw err
      this.advertisement.port = +available
      this.sock.bind(available)
      const socket = this.sock.sock || this.sock
      socket.server.on('error', error => {
        if (error.code !== 'EADDRINUSE') throw error
        // Another process may bind after portfinder releases the probe.
        this.bindSocket(+available + 1)
      })
    })
  }

  startDiscovery() {
    if (this.closed || this.draining) return
    this.discovery = new Discovery(this.advertisement, this.discoveryOptions)

    this.discovery.on('added', obj => {
      if (
        obj.advertisement.axon_type != this.oppo ||
        obj.advertisement.key != this.advertisement.key ||
        this.advertisement.namespace != obj.advertisement.namespace
      )
        return

      this.onAdded(obj)
      this.emit('cote:added', obj)
    })
    this.discovery.on('removed', obj => {
      if (
        obj.advertisement.axon_type != this.oppo ||
        obj.advertisement.key != this.advertisement.key ||
        this.advertisement.namespace != obj.advertisement.namespace
      )
        return

      this.onRemoved(obj)
      this.emit('cote:removed', obj)
    })
  }

  onAdded() {}

  onRemoved() {}

  beginDrain() {
    this.draining = true
    if (this.type !== 'req' && this.discovery) this.discovery.stop()
  }

  whenIdle() {
    if (!this.pending) return Promise.resolve()
    return new Promise(resolve => {
      this.resolveIdle = resolve
    })
  }

  complete() {
    if (--this.pending === 0 && this.resolveIdle) {
      this.resolveIdle()
      this.resolveIdle = null
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    lifecycle.components.delete(this)
    if (this.resolveIdle) this.resolveIdle()
    clearInterval(this.monitorInterval)
    clearTimeout(this.drawTimer)
    if (this.monitorStatusPublisher) this.monitorStatusPublisher.close()
    if (this.cleanup) this.cleanup()
    this.sock && this.sock.close()
    this.discovery && this.discovery.stop()
  }
}
