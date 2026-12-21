import type { DiscoveryOptions } from './discovery'
import createTerminal from 'charm'
import Component, { type Advertisement } from './component'
import Configurable from './configurable'
import type { SubSocket } from '../transport'
import { axon } from '../transport'

export interface Terminal {
  pipe(stream: NodeJS.WritableStream): void
  reset(): this
  erase(area: string): this
  position(x: number, y: number): this
  foreground(color: string): this
  write(text: string): this
  move(x: number, y?: number): this
}
const charm: Terminal = createTerminal()

const defaultOptions = {
  monitor: true,
  log: false,
}

export type MonitorAdvertisement = Omit<Advertisement, 'port'> & {
  port?: number | string
}
interface Monitor {
  on(
    event: 'status',
    listener: (status: { id: string; nodes: Array<string | null> }) => void
  ): this
  on(event: string, listener: import('./component').Callback): this
}
@Configurable
class Monitor extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  declare sock: SubSocket
  declare stream?: NodeJS.WritableStream
  constructor(
    advertisement: MonitorAdvertisement,
    discoveryOptions: DiscoveryOptions = {},
    stream?: NodeJS.WritableStream
  ) {
    advertisement.type = 'monitor'

    discoveryOptions = { ...defaultOptions, ...discoveryOptions }

    if (typeof advertisement.port === 'string')
      advertisement.port = Number(advertisement.port)
    super(advertisement as Advertisement, discoveryOptions)

    this.stream = stream

    this.sock = new axon.SubEmitterSocket()
    this.sock.sock.on('bind', () => this.startDiscovery())

    this.sock.on('status', status => this.emit('status', status))

    this.bindSocket()
  }

  startDiscovery() {
    super.startDiscovery()

    const discovery = this.discovery
    if (
      !discovery ||
      this.closed ||
      this.draining ||
      this.discoveryOptions.disableScreen
    )
      return

    const interval = this.discoveryOptions.interval || 5000

    charm.pipe(this.stream || process.stdout)
    charm
      .reset()
      .erase('screen')
      .position(0, 0)
      .write(
        '                                                                                    '
      )

    const draw = () => {
      charm.erase('screen')
      let index = 3
      charm.position(0, 2)
      charm
        .foreground('green')
        .write('Name')
        .move(16)
        .write('id')
        .move(37)
        .write('Address')
        .move(11)
        .write('Port')

      charm.erase('down')

      discovery.eachNode(node => {
        const port = String(node.advertisement.port || '----')
        charm
          .position(0, index)
          .foreground('cyan')
          .write(node.advertisement.name.slice(0, 20))
          .move(20 - node.advertisement.name.length, 0)
          .foreground('magenta')
          .write(node.id)
          .move(3, 0)
          .foreground('yellow')
          .write(node.address)
          .move(3, 0)
          .foreground('red')
          .write(port)
        index++
      })

      charm.position(0, 1)

      this.drawTimer = setTimeout(draw, interval)
    }

    draw()
  }
}

export default Monitor
