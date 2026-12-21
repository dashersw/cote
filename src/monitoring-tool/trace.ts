import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Callback } from '../components/component'
import type { Message } from '../components/messages'

// Diagnostic IDs only. Use a fresh random namespace for each block of 65536.
const hex = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0')
)
let suffix = ''
let serial = 65536
function nextId() {
  if (serial === 65536) {
    suffix = randomUUID().slice(4)
    serial = 0
  }
  const id = serial++
  return hex[id >>> 8] + hex[id & 255] + suffix
}

export interface Span {
  traceId: string
  spanId: string
  parentId?: string
  publisher?: string
  client?: number
}
export const context = new AsyncLocalStorage<Span>()
export function newSpan(client?: number): Span {
  const parent = context.getStore()
  return {
    traceId: parent?.traceId ?? nextId(),
    parentId: parent?.spanId,
    spanId: nextId(),
    client,
  }
}

const valid = (value: unknown) =>
  typeof value === 'string' && value.length === 36 && !/[^a-f0-9-]/.test(value)
export function inbound(
  frame: Span,
  receive: (req: Message, cb: Callback) => void,
  req: Message,
  cb: Callback
) {
  if (!valid(frame?.traceId) || !valid(frame.spanId)) return receive(req, cb)
  context.run(
    { traceId: frame.traceId, spanId: frame.spanId },
    receive,
    req,
    cb
  )
}

// A traced publication carries one additional, non-payload frame.
export function delivery(frame: Span | string) {
  // Three fixed-width UUIDs. No JSON parsing or intermediate metadata object.
  if (typeof frame === 'string') {
    if (frame.length !== 108 || /[^a-f0-9-]/.test(frame)) return
    return {
      traceId: frame.slice(0, 36),
      spanId: nextId(),
      parentId: frame.slice(36, 72),
      publisher: frame.slice(72),
    }
  }
  if (
    !valid(frame?.traceId) ||
    !valid(frame.spanId) ||
    typeof frame.publisher !== 'string'
  )
    return
  return {
    traceId: frame.traceId,
    spanId: nextId(),
    parentId: frame.spanId,
    publisher: frame.publisher,
  }
}
