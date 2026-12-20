import type { Advertisement, DiscoveryOptions, LocalNode } from '../types'
import { Discover } from '../transport'

import colors from 'colors'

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

class Discovery extends Discover {
  declare static defaults: DiscoveryOptions
  declare advertisement: Advertisement
  constructor(advertisement: Advertisement, options: DiscoveryOptions) {
    options = { ...defaultOptions, ...Discovery.defaults, ...options }

    // stop() is otherwise a no-op until the discovery transport has bound.
    let stopped = false
    super(options, () => {
      if (stopped) this.stop()
    })
    const stop = this.stop
    this.stop = () => {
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
