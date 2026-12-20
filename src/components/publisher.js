const Configurable = require('./configurable')
const Component = require('./component')
const axon = require('@dashersw/axon')

module.exports = class Publisher extends Configurable(Component) {
  constructor(advertisement, discoveryOptions) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    this.sock.sock.on('bind', () => this.startDiscovery())

    this.bindSocket()
  }

  publish(topic, data) {
    let namespace = ''

    if (this.advertisement.namespace) {
      namespace = this.advertisement.namespace + '::'
    }

    topic = 'message::' + namespace + topic
    this.sock.emit(topic, data)
  }

  get type() {
    return 'pub-emitter'
  }

  get oppo() {
    return 'sub-emitter'
  }
}
