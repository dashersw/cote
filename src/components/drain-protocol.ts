import type Responder from './responder'
import type { Peer, RequestSocket } from '../transport'
import { axon } from '../transport'
import uuid from '../id'

// Axon uses the last frame as the correlation id. This id cannot collide
// with normal identity:sequence ids. Older requesters ignore unknown ids.
const DRAIN = 'cote:drain:v1'

function notify(responder: Responder, peer: Peer) {
  const token = uuid()
  responder.pending++
  const acknowledge = () => {
    if (!responder.acks.delete(token)) return
    peer.removeListener('close', acknowledge)
    responder.complete()
  }
  responder.acks.set(token, acknowledge)
  peer.once('close', acknowledge)
  peer.write(responder.sock.pack([responder.drainId, token, DRAIN]))
}

function listen(socket: RequestSocket) {
  // Use Axon's frame decoder with the originating socket still available.
  socket.onmessage = peer =>
    axon.Socket.prototype.onmessage.call({
      emit(event: string, ...args: unknown[]) {
        const id = args.pop()
        if (typeof id !== 'string') return
        if (id === DRAIN) {
          if (typeof args[0] !== 'string' || typeof args[1] !== 'string') return
          peer.drainId = args[0]
          // TCP ordering puts this after every previously sent request.
          peer.write(socket.pack([{ __coteDrainAck: args[1] }, DRAIN]))
          return
        }
        const callback = socket.callbacks[id]
        if (!callback || callback.sock !== peer) return
        delete socket.callbacks[id]
        callback(...args)
      },
    })
}

export default { notify, listen }
