import Component from './component'
import Configurable from './configurable'
import type { Advertisement, DiscoveryOptions } from '../types'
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
    this.sock.sock.on('bind', () => this.startDiscovery())

    this.bindSocket()
  }

  publish<T = unknown>(topic: string, data: T) {
    let namespace = ''

    if (this.advertisement.namespace) {
      namespace = this.advertisement.namespace + '::'
    }

    topic = 'message::' + namespace + topic
    this.sock.emit(topic, data)
  }

  get type(): 'pub-emitter' {
    return 'pub-emitter'
  }

  get oppo(): 'sub-emitter' {
    return 'sub-emitter'
  }
}

export default Publisher
