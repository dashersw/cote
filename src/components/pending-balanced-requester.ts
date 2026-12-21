import type { Peer, RequestSocket } from '../transport'
import Requester from './requester'
import uuid from '../id'

class PendingBalancedRequester extends Requester {
  static readonly strategy: string = 'Pending balanced'

  constructor(...args: ConstructorParameters<typeof Requester>) {
    super(...args)
    // Axon removes replies itself, while Requester also deletes callbacks on
    // timeout and disconnect. Count at the shared boundary, once per entry.
    this.sock.callbacks = new Proxy(this.sock.callbacks, {
      set(table, id: string, callback: RequestSocket['callbacks'][string]) {
        if (table[id]) table[id].sock.count!--
        const peer = callback.sock
        peer.count = (peer.count ?? 0) + 1
        table[id] = callback
        return true
      },
      deleteProperty(table, id: string) {
        if (table[id]) table[id].sock.count!--
        return delete table[id]
      },
    })
  }

  selectSocket(peers: Peer[]) {
    let best = peers[0]
    for (const peer of peers) {
      peer.count ??= 0
      if (peer.count < best.count!) best = peer
    }
    if (!best.uuid) best.uuid = uuid()
    return best
  }
}

export default PendingBalancedRequester
