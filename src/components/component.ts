import { EventEmitter2 } from 'eventemitter2'
import type {
  Advertisement,
  DiscoveryOptions,
  PeerNode,
  Callback,
} from '../types'
import type { ComponentSocket, PubSocket } from '../transport'
import portfinder from 'portfinder'
import lifecycle from '../drain'
import Discovery from './discovery'

// EventEmitter2 also dispatches through _on for once/partial listeners.
interface Events extends Omit<
  EventEmitter2,
  | 'on'
  | 'event'
  | 'eventNames'
  | 'off'
  | 'removeListener'
  | 'removeAllListeners'
> {
  get type(): string | undefined
  get oppo(): string | undefined
  off(type: string, listener: Callback): this
  removeListener(type: string, listener: Callback): this
  removeAllListeners(type?: string): this
  event: string
  eventNames(): string[]
  on(type: string, listener: Callback): this | void
  _on(
    type: string,
    listener: Callback,
    prepend?: boolean,
    options?: unknown
  ): this
}
interface Configuration extends Function {
  environment: string
  useHostNames: boolean
}
const EventEmitter = EventEmitter2 as unknown as new (
  options: import('eventemitter2').ConstructorOptions
) => Events

// Concurrent portfinder scans can chase one another across interfaces on
// Linux. Start the next scan only after the previous component calls bind.
const scans: Array<() => void> = []
function findPort(
  options: { host?: string; port?: number },
  callback: (err: Error | null, port: number) => void
) {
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

class Component extends EventEmitter {
  declare advertisement: Advertisement & { key: string }
  declare discoveryOptions: DiscoveryOptions
  declare discovery?: Discovery
  declare sock: ComponentSocket

  declare pending: number
  declare closed?: boolean
  declare draining?: boolean
  declare resolveIdle?: (() => void) | null
  declare monitorInterval?: NodeJS.Timeout
  declare drawTimer?: NodeJS.Timeout
  declare monitorStatusPublisher?: PubSocket
  declare cleanup?: () => void
  constructor(
    advertisement: Advertisement,
    discoveryOptions: DiscoveryOptions = {}
  ) {
    super({
      wildcard: true, // should the event emitter use wildcards.
      delimiter: '::', // the delimiter used to segment namespaces, defaults to `.`.
      newListener: false, // if you want to emit the newListener event set to true.
      maxListeners: 2000, // the max number of listeners that can be assigned to an event, defaults to 10.
    })

    lifecycle.register(this)
    this.pending = 0
    const key =
      (this.constructor as Configuration).environment +
      '$$' +
      (advertisement.key || '')

    this.advertisement = Object.assign(advertisement, { key })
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
      const socket = 'sock' in this.sock ? this.sock.sock : this.sock
      socket.server.on('error', (error: NodeJS.ErrnoException) => {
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

  onAdded(node: PeerNode) {}

  onRemoved(node: PeerNode) {}

  beginDrain() {
    this.draining = true
    if (this.type !== 'req' && this.discovery) this.discovery.stop()
  }

  whenIdle() {
    if (!this.pending) return Promise.resolve()
    return new Promise<void>(resolve => {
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

export default Component
