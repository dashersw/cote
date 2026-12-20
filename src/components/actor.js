const Requester = require('./requester')
const Responder = require('./responder')

// Both components mutate their advertisements. Never share an advertisement
// between them, even when they use the same key and namespace.
module.exports = class Actor {
  constructor(advertisement = {}, discoveryOptions = {}) {
    this.options = { name: 'Actor', ...advertisement, routeByType: true }
    this.discoveryOptions = discoveryOptions
  }

  get closed() {
    return Boolean(
      this.disposed ||
      (this.requester && this.requester.closed) ||
      (this.responder && this.responder.closed)
    )
  }

  on(type, handler) {
    if (this.closed) throw new Error('Instance is closed.')
    if (!this.responder) {
      this.responder = new Responder({ ...this.options }, this.discoveryOptions)
    }
    this.responder.on(type, handler)
    return this
  }

  off(type, handler) {
    if (this.responder) this.responder.off(type, handler)
    return this
  }

  send(type, data, callback) {
    if (typeof data === 'function') {
      callback = data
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

  close() {
    this.disposed = true
    if (this.responder) this.responder.close()
    if (this.requester) this.requester.close()
  }
}
