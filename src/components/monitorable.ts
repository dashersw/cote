import type { PeerNode } from './discovery'
import { decorationTarget, installMembers } from './configurable'
import type Component from './component'
import { axon, connectPeer } from '../transport'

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
  const pending = new WeakMap<Component, Set<string>>()
  const start = target.prototype.startDiscovery
  const methods: Monitoring &
    Pick<Component, 'startDiscovery'> &
    ThisType<Component & Monitoring> = {
    startDiscovery() {
      start.call(this)
      if (!this.discovery || this.closed || this.draining) return

      const watch = (obj: PeerNode) => {
        const adv = obj.advertisement

        if (
          adv.type != 'monitor' ||
          this.closed ||
          this.draining ||
          !this.advertisement.key.startsWith(adv.key)
        ) {
          return
        }

        this.onMonitorAdded(obj)
      }
      this.discovery.on('added', watch)
      this.discovery.on('helloReceived', watch)
    },

    onMonitorAdded(obj: PeerNode) {
      const port = obj.advertisement.port
      if (port == null) return
      if (!this.monitorStatusPublisher) {
        this.monitorStatusPublisher = new axon.PubEmitterSocket()
        this.monitorStatusPublisher.sock.set('retry timeout', 0)
        const socket = this.monitorStatusPublisher.sock
        pending.set(this, new Set())
        // Axon emits socket close before removing the peer from socks.
        socket.on('socket close', peer => {
          if (socket.socks.some(other => other !== peer)) return
          clearInterval(this.monitorInterval)
          this.monitorInterval = undefined
        })
      }

      const attempts = pending.get(this)!
      const connected = () =>
        this.monitorStatusPublisher!.sock.socks.some(peer => peer.id === obj.id)
      if (attempts.has(obj.id) || connected()) return
      attempts.add(obj.id)
      let address = obj.address
      if (target.useHostNames) address = obj.hostName

      connectPeer(
        this.monitorStatusPublisher.sock,
        port,
        address,
        () => attempts.delete(obj.id),
        peer => {
          attempts.delete(obj.id)
          if (this.closed || this.discovery!.isRetired(obj) || connected())
            return peer.destroy()
          peer.id = obj.id
          this.monitorInterval ??= setInterval(
            () => this.onMonitorInterval(),
            this.discoveryOptions.statusInterval || 5000
          )
        }
      )
    },

    onMonitorInterval() {
      const discovery = this.discovery
      if (!discovery || !this.monitorStatusPublisher?.sock.socks.length) return

      const nodes = (
        'socks' in this.sock ? this.sock.socks : this.sock.sock.socks
      ).map(s => {
        if (s.id || s.verifyInstance) return s.id

        for (const id in discovery.nodes) {
          const node = discovery.nodes[id]

          // Discovery includes unrelated services that can reuse this endpoint.
          if (
            node.advertisement.axon_type == this.oppo &&
            node.advertisement.key == this.advertisement.key &&
            node.advertisement.namespace == this.advertisement.namespace &&
            !discovery.isRetired(node) &&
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
