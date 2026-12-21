import type { Peer, Transport } from '../transport'
import type { PeerNode } from './discovery'

// An unknown reply ID or a topic outside message:: is ignored by legacy peers.
// The first complete AMP frame identifies this listener even after port reuse.
function identity(socket: Transport, id: string) {
  return socket.pack(['cote:instance:' + id])
}

export function announce(socket: Transport, id: string) {
  const frame = identity(socket, id)
  socket.prependListener('connect', (peer: Peer) => peer.write(frame))
}

export function checkFirstFrame(socket: Transport) {
  const decode = socket.onmessage.bind(socket)
  socket.onmessage = peer => {
    const receive = decode(peer)
    return frame => {
      if (peer.verifyInstance) peer.verifyInstance(frame)
      else receive(frame)
    }
  }
}

export function verify(
  socket: Transport,
  peer: Peer,
  node: PeerNode,
  ready: () => void
) {
  if (!node.advertisement.instanceFrame) return ready()
  const expected = identity(socket, node.id)
  peer.verifyInstance = frame => {
    // Keep rejecting buffered frames even after destroy().
    if (!frame.equals(expected)) return peer.destroy()
    delete peer.verifyInstance
    ready()
  }
}
