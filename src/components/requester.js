const Configurable = require('./configurable')
const Monitorable = require('./monitorable')
const Component = require('./component')
const axon = require('@dashersw/axon')
const protocol = require('./drain-protocol')
const { timeoutError } = require('../drain')

const SUBSET_IDENTIFIER = '__subset'

module.exports = class Requester extends Monitorable(Configurable(Component)) {
  constructor(advertisement, discoveryOptions) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.sock.set('retry timeout', 0)
    this.timeout = advertisement.timeout || process.env.COTE_REQUEST_TIMEOUT

    protocol.listen(this.sock)
    this.queued = new Map()
    this.sock.on('socket close', peer => {
      for (const callback of Object.values(this.sock.callbacks)) {
        if (callback.sock === peer) callback(new Error('lost connection'))
      }
    })
    this.startDiscovery()
  }

  selectSocket(peers) {
    return peers[this.sock.n++ % peers.length]
  }

  // Retries keep the original deadline, subset and pending count.
  dispatch(args, callback) {
    try {
      return this.sendToPeer(args, callback)
    } catch (error) {
      callback(error)
    }
  }

  sendToPeer(args, callback) {
    const subset = args[0][SUBSET_IDENTIFIER]
    const peers = this.sock.socks.filter(
      peer =>
        peer.id &&
        peer.writable &&
        !peer.drainId &&
        (!subset || peer.subset == subset)
    )
    if (!peers.length) {
      this.queued.set(callback, args)
      return
    }

    const peer = this.selectSocket(peers)
    const id = this.sock.id()
    let data = args[0]
    if (subset !== undefined) {
      data = { ...data }
      delete data[SUBSET_IDENTIFIER]
    }
    const packet = this.sock.pack([data, ...args.slice(1), id])
    const record = this.trackResponse(peer)
    const reply = (...result) => {
      if (
        peer.drainId &&
        result[0] &&
        result[0].__coteRejected === peer.drainId
      ) {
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

  trackResponse() {}

  onAdded(obj) {
    super.onAdded(obj)

    const address = this.constructor.useHostNames ? obj.hostName : obj.address

    if (this.sock.socks.some(peer => peer.id === obj.id)) return

    // A replacement may reuse an address while its predecessor still has
    // in-flight calls. Keep the discovery identity on the connection itself.
    this.sock.connect(obj.advertisement.port, address, peer => {
      if (this.closed) return peer.destroy()
      peer.id = obj.id
      peer.subset = obj.advertisement.subset
      for (const [callback, args] of [...this.queued]) {
        const subset = args[0][SUBSET_IDENTIFIER]
        if (subset && subset != peer.subset) continue
        this.queued.delete(callback)
        this.dispatch(args, callback)
      }
    })
  }

  send(...args) {
    if (typeof args[args.length - 1] === 'function') {
      const callback = args.pop()
      return this.request(args, callback)
    }
    return new Promise((resolve, reject) => {
      this.request(args, (err, res) => (err ? reject(err) : resolve(res)))
    })
  }

  request(args, callback) {
    if (this.draining || this.closed) {
      const error = new Error('Requester is draining or closed.')
      error.code = 'COTE_DRAINING'
      process.nextTick(callback, error)
      return
    }

    const timeout = args[0].__timeout || this.timeout
    this.pending++
    let timer
    const finish = (...result) => {
      clearTimeout(timer)
      this.queued.delete(finish)
      delete this.sock.callbacks[finish.id]
      this.complete()
      callback(...result)
    }
    if (timeout) {
      timer = setTimeout(() => {
        finish(new Error('Request timed out.'))
      }, timeout)
    }
    return this.dispatch(args, finish)
  }

  abortPending() {
    for (const callback of this.queued.keys()) callback(timeoutError())
    for (const callback of Object.values(this.sock.callbacks))
      callback(timeoutError())
  }

  get type() {
    return 'req'
  }
  get oppo() {
    return 'rep'
  }
}
