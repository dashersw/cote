import type { Peer, Sample } from '../transport'
import type { Advertisement, DiscoveryOptions } from '../types'
import Requester from './requester'
import _ from 'lodash'

class TimeBalancedRequester extends Requester {
  declare requestId: number
  declare MAX_REQUESTS: number
  declare CALCULATION_TIMEOUT: number
  constructor(
    advertisement: Advertisement,
    discoveryOptions?: DiscoveryOptions
  ) {
    super(advertisement, discoveryOptions)
    this.requestId = 0
    this.MAX_REQUESTS = 10
    this.CALCULATION_TIMEOUT = 10000
  }

  selectSocket(peers: Peer[]) {
    const now = Date.now()
    const explore = this.requestId++ % this.MAX_REQUESTS === 0
    const fresh = peers.find(peer => !peer.samples)
    if (fresh) {
      fresh.samples = []
      return fresh
    }
    if (explore) return _.sample(peers)!

    // Sample at selection time instead of keeping a timer per request.
    for (const peer of peers) {
      peer.samples = peer.samples!.filter(
        s => now - s.sent <= this.CALCULATION_TIMEOUT
      )
      peer.average =
        _.meanBy(peer.samples, sample => (sample.end || now) - sample.sent) || 0
    }
    return _.minBy(peers, 'average')!
  }

  trackResponse(peer: Peer) {
    const sample: Sample = { sent: Date.now() }
    peer.samples!.push(sample)
    return (result: unknown[]) => {
      sample.end = Date.now()
      result.push({ averageTime: peer.average || 0 })
    }
  }
}

export default TimeBalancedRequester
