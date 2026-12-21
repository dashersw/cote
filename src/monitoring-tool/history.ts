import type { Report } from './telemetry'

function bucket() {
  return {
    requests: 0,
    replies: 0,
    events: 0,
    errors: 0,
    timeouts: 0,
    retries: 0,
    dropped: 0,
  }
}
interface Mesh {
  components: number
  processes: number
  hosts: number
  connections: number
  sightings: number
  reporters: number
  possible: number
}
type Point = ReturnType<typeof bucket> & {
  time: number
  pending: number
  mesh?: Mesh
  p50?: number
  p95?: number
  p99?: number
}
type Entry = Omit<Report['rows'][number], 'payload'> & { source: string }
export class History {
  readonly points: Point[] = []
  readonly rows: Entry[] = []
  private counts = bucket()
  private latencies: number[] = []
  private pending = new Map<string, { time: number; value: number }>()
  private mesh?: Mesh
  private visibility = new Map<string, { time: number; peers: string[] }>()
  topology(
    ids: Set<string>,
    processes: number,
    hosts: number,
    connections: number
  ) {
    const now = Date.now()
    const components = ids.size
    let reporters = 0,
      sightings = 0
    for (const [id, report] of this.visibility) {
      if (!ids.has(id) || now - report.time > 3500) {
        this.visibility.delete(id)
        continue
      }
      reporters++
      for (const peer of report.peers)
        if (peer !== id && ids.has(peer)) sightings++
    }
    this.mesh = {
      components,
      processes,
      hosts,
      connections,
      sightings,
      reporters,
      possible: components * Math.max(0, components - 1),
    }
  }
  record(report: Report) {
    this.visibility.set(report.id, { time: Date.now(), peers: report.visible })
    const counts = this.counts
    counts.events += report.events
    counts.dropped += report.dropped
    counts.errors += report.unassigned || 0
    counts.timeouts += report.unassignedTimeouts || 0
    let value = 0
    for (const peer of Object.values(report.peers)) {
      counts.requests += peer.requests
      counts.replies += peer.replies
      counts.errors += peer.errors
      counts.timeouts += peer.timeouts
      value += peer.pending
    }
    this.pending.set(report.id, { time: Date.now(), value })
    for (const row of report.rows) {
      if (row.kind === 'reply' && row.ms !== undefined)
        this.latencies.push(row.ms)
      if (row.kind === 'retry') counts.retries++
      const entry = { ...row, source: report.id }
      delete entry.payload
      this.rows.push(entry)
    }
    if (this.rows.length > 6000) this.rows.splice(0, this.rows.length - 6000)
  }
  sample(time = Date.now()) {
    let pending = 0
    for (const [id, p] of this.pending) {
      if (time - p.time > 3500) this.pending.delete(id)
      else pending += p.value
    }
    const sorted = this.latencies.sort((a, b) => a - b)
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]
    const point = {
      time,
      ...this.counts,
      mesh: this.mesh,
      pending,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    }
    this.points.push(point)
    if (this.points.length > 300) this.points.shift()
    this.latencies = []
    this.counts = bucket()
    return point
  }
}
