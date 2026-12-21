import type { RedisOptions } from 'ioredis'
import type Requester from './requester'
import type Subscriber from './subscriber'
import type { Advertisement } from './component'
import type { BridgeSocket } from './sockend'
import { Discover } from '../transport'

import colors from 'colors'

export interface DiscoveryOptions {
  environment?: string
  useHostNames?: boolean
  port?: number
  address?: string
  broadcast?: string | null
  multicast?: string | null
  multicastTTL?: number
  unicast?: string | string[]
  key?: string
  reuseAddr?: boolean
  ignore?: boolean
  ignoreInstance?: boolean
  mastersRequired?: number
  weight?: number
  client?: boolean
  server?: boolean
  helloInterval?:
    number | ((this: import('../transport').DiscoveryTransport) => number)
  checkInterval?: number
  nodeTimeout?: number
  masterTimeout?: number
  monitor?: boolean
  /** Allow payload previews on trusted, explicitly enabled monitoring tools. */
  monitorPayloads?: boolean
  /** Include server stack traces in error replies to upgraded requesters. */
  sendErrorStack?: boolean
  log?: boolean
  logUnknownEvents?: boolean
  helloLogsEnabled?: boolean
  statusLogsEnabled?: boolean
  ignoreProcess?: boolean
  disableScreen?: boolean
  interval?: number
  statusInterval?: number
  redis?: RedisOptions & { url?: string }
}

export interface LocalNode {
  isMaster: boolean
  isMasterEligible: boolean
  weight: number
  id: string
  address: string
  processId: string
  processCommand: string
  advertisement: Advertisement & { type: string }
}

export interface PeerNode extends LocalNode {
  lastSeen: number
  port: number
  hostName: string
  advertisement: Advertisement & { key: string; type: string }
  namespace?: string
  requester?: Requester
  subscriber?: Subscriber
  requesterSocketHandler?: (socket: BridgeSocket) => void
}

const defaultOptions = {
  helloInterval: 2000,
  checkInterval: 4000,
  nodeTimeout: 5000,
  masterTimeout: 6000,
  monitor: false,
  log: true,
  helloLogsEnabled: true,
  statusLogsEnabled: true,
  ignoreProcess: false,
}

// UDP hellos can arrive after drain, when another service owns the port.
// Copies sharing node-discover also share a process ID. Only reject IDs
// explicitly stopped here, retaining a bounded history for delayed packets.
const retired = new Set<string>()
const recent: string[] = []
let cursor = 0

class Discovery extends Discover {
  isRetired(node: PeerNode) {
    return node.processId === this.me.processId && retired.has(node.id)
  }

  declare static defaults: DiscoveryOptions
  declare advertisement: Advertisement
  constructor(advertisement: Advertisement, options: DiscoveryOptions) {
    options = { ...defaultOptions, ...Discovery.defaults, ...options }

    // stop() is otherwise a no-op until the discovery transport has bound.
    let stopped = false
    super(options, () => {
      if (stopped) this.stop()
    })
    // node-discover registers evaluateHello during construction. Filter before
    // it caches a node or notifies any listener, including Sockend and monitors.
    const evaluate = this.evaluateHello
    this.broadcast.removeListener('hello', evaluate)
    this.evaluateHello = (data, packet, remote) => {
      if (
        stopped ||
        (packet.pid === this.me.processId && retired.has(packet.iid))
      )
        return
      evaluate(data, packet, remote)
    }
    this.broadcast.on('hello', this.evaluateHello)
    const stop = this.stop
    this.stop = () => {
      if (!stopped) {
        retired.delete(recent[cursor])
        recent[cursor] = this.me.id
        cursor = (cursor + 1) % 4096
        retired.add(this.me.id)
      }
      stopped = true
      return stop()
    }

    this.advertisement = { type: 'service', ...advertisement }

    this.advertise(this.advertisement)

    this.me.id = this.broadcast.instanceUuid
    this.me.processId = this.broadcast.processUuid
    this.me.processCommand = process.argv
      .slice(1)
      .map(n => {
        return n.split('/').slice(-2).join('/')
      })
      .join(' ')

    options.log && this.log(this.helloLogger())

    this.on('added', obj => {
      if (!options.monitor && obj.advertisement.key != this.advertisement.key)
        return

      options.log &&
        options.statusLogsEnabled &&
        options.helloLogsEnabled &&
        this.log(this.statusLogger(obj, 'online'))
    })

    this.on('removed', obj => {
      if (!options.monitor && obj.advertisement.key != this.advertisement.key)
        return

      options.log &&
        options.statusLogsEnabled &&
        this.log(this.statusLogger(obj, 'offline'))
    })
  }

  static setDefaults(options: DiscoveryOptions) {
    this.defaults = options
  }

  log(logs: string[]) {
    console.log.apply(console.log, logs)
  }

  helloLogger() {
    return [
      colors.white("\nHello! I'm"),
      ...this.statusLogger(this.me),
      '\n========================\n'.white,
    ]
  }

  statusLogger(obj: LocalNode, status?: 'online' | 'offline') {
    const logs: string[] = []

    if (status) {
      const statusLog = status == 'online' ? '.online'.green : '.offline'.red
      logs.push(
        this.advertisement.name,
        '>',
        obj.advertisement.type.magenta + statusLog
      )
    } else {
      logs.push()
    }

    logs.push(`${obj.advertisement.name.white}${'#'.grey}${obj.id.grey}`)

    if (obj.advertisement.port) {
      logs.push('on', obj.advertisement.port.toString().blue)
    }

    return logs
  }
}

export default Discovery
