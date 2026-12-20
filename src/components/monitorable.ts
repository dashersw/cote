import { decorationTarget, installMembers } from './configurable'
import type Component from './component'
import type { PeerNode } from '../types'
import { axon } from '../transport'

export interface Monitoring {
  onMonitorAdded(node: PeerNode): void
  onMonitorInterval(): void
}

type Configured = typeof Component & { readonly useHostNames: boolean }
export default function Monitorable<T extends Configured>(
  base: T,
  context?: ClassDecoratorContext
) {
  const target = decorationTarget(base, context)
  const start = target.prototype.startDiscovery
  const methods: Monitoring &
    Pick<Component, 'startDiscovery'> &
    ThisType<Component & Monitoring> = {
    startDiscovery() {
      start.call(this)
      if (!this.discovery || this.closed || this.draining) return

      this.discovery.on('added', obj => {
        const adv = obj.advertisement

        if (
          adv.type != 'monitor' ||
          !this.advertisement.key.startsWith(adv.key)
        ) {
          return
        }

        this.onMonitorAdded(obj)
      })
    },

    onMonitorAdded(obj: PeerNode) {
      const port = obj.advertisement.port
      if (port == null) return
      if (!this.monitorStatusPublisher) {
        this.monitorStatusPublisher = new axon.PubEmitterSocket()
        this.monitorStatusPublisher.sock.set('retry timeout', 0)
        const statusInterval = this.discoveryOptions.statusInterval || 5000

        this.monitorInterval = setInterval(
          () => this.onMonitorInterval(),
          statusInterval
        )
      }

      let address = obj.address
      if (target.useHostNames) address = obj.hostName

      this.monitorStatusPublisher.connect(port, address)
    },

    onMonitorInterval() {
      const discovery = this.discovery
      if (!discovery || !this.monitorStatusPublisher?.sock.socks.length) return

      const nodes = (
        'socks' in this.sock ? this.sock.socks : this.sock.sock.socks
      ).map(s => {
        if (s.id) return s.id

        for (const id in discovery.nodes) {
          const node = discovery.nodes[id]

          if (
            (target.useHostNames
              ? s._host == node.hostName
              : s.remoteAddress == node.address) &&
            s.remotePort == node.advertisement.port
          ) {
            s.id = node.id

            return s.id
          }
        }
      })

      this.monitorStatusPublisher.emit('status', {
        id: discovery.me.id,
        nodes: nodes,
      })
    },
  }
  installMembers(target.prototype, methods)
  return target as T & (new (...args: any[]) => Monitoring)
}
