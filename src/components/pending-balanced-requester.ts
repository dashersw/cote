import type { Peer } from '../transport'
import Requester from './requester'
import _ from 'lodash'
import uuid from '../id'

class PendingBalancedRequester extends Requester {
  selectSocket(peers: Peer[]) {
    for (const peer of peers) peer.count = 0
    for (const callback of Object.values(this.sock.callbacks))
      callback.sock.count!++
    const peer = _.minBy(peers, 'count')!
    if (!peer.uuid) peer.uuid = uuid()
    return peer
  }
}

export default PendingBalancedRequester
