import { maxFrame } from '../components/framing'
import type { Peer, Transport } from '../transport'
import { context, delivery, type Span } from './trace'
import type { Callback } from '../components/component'

// Batch only within a single turn, topic and peer. Snapshot JSON at publish time.
export const batchLimit = 65536
const limit = Math.min(maxFrame, batchLimit)
const maxItems = 64
export class Publications {
  private topic = ''
  private body = ''
  private size = 0
  private count = 0
  private scheduled = false
  constructor(
    private socket: Transport,
    private peer: Peer,
    private publisher: string
  ) {}
  private finish = () => {
    this.scheduled = false
    this.flush()
  }
  flush() {
    if (!this.count) return
    const body = this.body + ']'
    this.count = 0
    this.body = ''
    if (this.peer.writable)
      this.peer.write(
        this.socket.pack([this.topic, body, 'b:' + this.publisher])
      )
  }
  append(topic: string, value: string | Buffer, span: Span) {
    if (Buffer.isBuffer(value)) {
      this.flush()
      return false
    }
    const item = '"' + span.traceId + span.spanId + '",' + value
    const bytes = Buffer.byteLength(item) + 1
    if (
      this.topic !== topic ||
      this.count === maxItems ||
      this.size + bytes > limit
    )
      this.flush()
    if (!this.count) {
      // Three AMP strings, their prefixes, the publisher marker and closing bracket.
      this.size =
        1 +
        3 * (4 + 2) +
        Buffer.byteLength(topic) +
        2 +
        Buffer.byteLength(this.publisher) +
        1
      if (this.size + bytes > limit) return false
      this.topic = topic
    }
    this.body += (this.count++ ? ',' : '[') + item
    this.size += bytes
    if (!this.scheduled) {
      this.scheduled = true
      process.nextTick(this.finish)
    }
    return true
  }
}

export function unpackBatch(
  marker: string,
  args: unknown[],
  arity: number,
  fn: Callback
) {
  const body = args[arity - 1]
  if (typeof body !== 'string' || body.length > limit || marker.length !== 38)
    return
  let values: unknown
  try {
    values = JSON.parse(body)
  } catch {
    return
  }
  if (
    !Array.isArray(values) ||
    values.length > 2 * maxItems ||
    values.length % 2
  )
    return
  const publisher = marker.slice(2)
  const spans: Span[] = []
  for (let i = 0; i < values.length; i += 2) {
    const ids = values[i]
    if (typeof ids !== 'string' || ids.length !== 72) return
    const span = delivery(ids + publisher)
    if (!span) return
    spans.push(span)
  }
  args.pop()
  for (let i = 0; i < spans.length; i++) {
    args[arity - 1] = values[2 * i + 1]
    context.run(spans[i], fn, ...args)
  }
}
