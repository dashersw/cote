import type Responder from './responder'
import type { Peer, RequestSocket } from '../transport'
import { axon } from '../transport'
import uuid from '../id'
import { capability, failure, decode } from './error-protocol'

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
  socket.identity = capability + socket.identity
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
        const encoded = id.startsWith(failure)
        const key = encoded ? id.slice(1) : id
        const callback = socket.callbacks[key]
        if (!callback || callback.sock !== peer) return
        delete socket.callbacks[key]
        if (encoded) args[0] = decode(args[0])
        callback(...args)
      },
    })
}

export default { notify, listen }
export { notify, listen }
