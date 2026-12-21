import { EventEmitter2 } from 'eventemitter2'

export interface Message {
  type: string
  __timeout?: number
  __subset?: string
  [field: string]: any
}

export default function matcher(messages?: readonly string[]) {
  if (!Array.isArray(messages)) return null
  const exact = new Set(messages)
  // Use the responder's own delimiter and wildcard semantics for routed calls.
  let patterns: EventEmitter2 | undefined
  for (const name of exact) {
    if (typeof name !== 'string' || !name.includes('*')) continue
    patterns ??= new EventEmitter2({
      wildcard: true,
      delimiter: '::',
      maxListeners: 0,
      ignoreErrors: true,
    })
    patterns.on(name, () => {})
  }
  return (type: string) => exact.has(type) || !!patterns?.emit(type)
}
