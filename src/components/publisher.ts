import {
  install as installFraming,
  jsonBody,
  publicationEncoder,
} from './framing'
import { announce } from './instance'
import type { DiscoveryOptions } from './discovery'
import Component, { type Advertisement } from './component'
import Configurable from './configurable'
import type { PubSocket } from '../transport'
import { axon } from '../transport'

@Configurable
class Publisher extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare sock: PubSocket
  constructor(
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    super(advertisement, discoveryOptions)

    this.sock = new axon.types[this.type]()
    installFraming(this.sock.sock)
    const socket = this.sock.sock
    socket.pack = publicationEncoder()
    // Axon normally serializes queued messages on the first connection.
    // Validate now and freeze JSON once so later mutations cannot break flush.
    const enqueue = socket.enqueue
    socket.enqueue = frames => {
      const snapshot = frames.map(value => {
        if (typeof value === 'string') return value
        if (Buffer.isBuffer(value)) return Buffer.from(value)
        return Buffer.from('j:' + jsonBody(value))
      })
      socket.pack(snapshot)
      enqueue(snapshot)
    }
    this.advertisement.instanceFrame = true
    this.sock.sock.on('bind', () => {
      this.startDiscovery()
      if (this.discovery) announce(this.sock.sock, this.discovery.me.id)
    })

    this.bindSocket()
  }

  wireTopic(topic: string) {
    let namespace = ''

    if (this.advertisement.namespace) {
      namespace = this.advertisement.namespace + '::'
    }

    return 'message::' + namespace + topic
  }

  publish<T = unknown>(topic: string, data: T) {
    this.sock.emit(this.wireTopic(topic), data)
  }

  get type(): 'pub-emitter' {
    return 'pub-emitter'
  }

  get oppo(): 'sub-emitter' {
    return 'sub-emitter'
  }
}

export default Publisher
