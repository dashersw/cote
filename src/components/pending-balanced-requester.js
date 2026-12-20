const Requester = require('./requester')
const _ = require('lodash')
const uuid = require('uuid')

module.exports = class PendingBalancedRequester extends Requester {
  selectSocket(peers) {
    for (const peer of peers) peer.count = 0
    for (const callback of Object.values(this.sock.callbacks))
      callback.sock.count++
    const peer = _.minBy(peers, 'count')
    if (!peer.uuid) peer.uuid = uuid.v4()
    return peer
  }
}
