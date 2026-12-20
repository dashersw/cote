const axon = require('@dashersw/axon')
const uuid = require('uuid')

// Axon uses the last frame as the correlation id. This id cannot collide
// with normal identity:sequence ids. Older requesters ignore unknown ids.
const DRAIN = 'cote:drain:v1'

function notify(responder, peer) {
  const token = uuid.v4()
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

function listen(socket) {
  // Use Axon's frame decoder with the originating socket still available.
  socket.onmessage = peer =>
    axon.Socket.prototype.onmessage.call({
      emit(event, ...args) {
        const id = args.pop()
        if (id === DRAIN) {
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

module.exports = { notify, listen }
