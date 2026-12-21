import type { Advertisement } from './component'
import type { DiscoveryOptions } from './discovery'
import type { Peer, Sample } from '../transport'
import Requester from './requester'
import _ from 'lodash'

class TimeBalancedRequester extends Requester {
  static readonly strategy: string = 'Time balanced'

  // Advance the total by elapsed time for every unfinished sample at once.
  private windows = new WeakMap<
    Peer,
    { head: number; pending: number; total: number; updated: number }
  >()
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
      this.windows.set(fresh, { head: 0, pending: 0, total: 0, updated: now })
      return fresh
    }
    if (explore) return _.sample(peers)!

    let best = peers[0]
    let bestScore = Infinity
    let least = best
    let hasReplies = false
    for (const peer of peers) {
      const window = this.advance(peer, now)
      const samples = peer.samples!
      while (
        window.head < samples.length &&
        now - samples[window.head].sent > this.CALCULATION_TIMEOUT
      ) {
        const sample = samples[window.head++]
        window.total -= (sample.end ?? now) - sample.sent
        if (sample.end === undefined) window.pending--
      }
      // Compact only after at least half the queue has expired.
      if (window.head && window.head * 2 >= samples.length) {
        samples.splice(0, window.head)
        window.head = 0
      }
      const size = samples.length - window.head
      peer.average = size ? window.total / size : 0
      if (size > window.pending) hasReplies = true
      if (window.pending < this.windows.get(least)!.pending) least = peer
      // Penalize queues without treating tiny latency differences as a
      // reason to send an entire batch to one peer. Date.now has ms precision.
      const score = Math.max(1, peer.average) * Math.max(1, window.pending)
      if (
        score < bestScore ||
        (score === bestScore &&
          window.pending < this.windows.get(best)!.pending)
      ) {
        bestScore = score
        best = peer
      }
    }
    return hasReplies ? best : least
  }

  private advance(peer: Peer, now: number) {
    const window = this.windows.get(peer)!
    window.total += (now - window.updated) * window.pending
    window.updated = now
    return window
  }

  trackResponse(peer: Peer) {
    const sample: Sample = { sent: Date.now() }
    const window = this.advance(peer, sample.sent)
    window.pending++
    peer.samples!.push(sample)
    return (result: unknown[], rejected = false) => {
      const now = Date.now()
      // A declined attempt did no work. Only search on this rare path.
      if (rejected) {
        const index = peer.samples!.indexOf(sample, window.head)
        if (index < 0) return
        this.advance(peer, now).pending--
        window.total -= now - sample.sent
        peer.samples!.splice(index, 1)
        return
      }
      // A late reply may already have left the rolling window.
      const oldest = peer.samples![window.head]
      if (oldest && sample.sent >= oldest.sent) {
        this.advance(peer, now).pending--
        sample.end = now
      }
      result.push({ averageTime: peer.average || 0 })
    }
  }
}

export default TimeBalancedRequester
