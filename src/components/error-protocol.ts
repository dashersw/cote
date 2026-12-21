import type { Transport } from '../transport'

// Axon echoes identity:sequence verbatim. Legacy responders simply echo the
// capability prefix. Only an encoded error changes the reply's correlation id.
export const capability = 'e1:'
export const failure = '!' + capability

// Keep protocol and prototype fields separate from application error details.
const reserved = new Set([
  'name',
  'message',
  'stack',
  'cause',
  'constructor',
  '__proto__',
  '__coteRejected',
  '__coteMiss',
])

function encode(error: Error, includeStack: boolean) {
  const fields: Record<string, unknown> = Object.create(null)
  const { name, message } = error
  const stack = includeStack ? error.stack : undefined
  const keys = new Set(Object.keys(error))
  if (Object.hasOwn(error, 'code')) keys.add('code')
  for (const key of keys) {
    if (reserved.has(key)) continue
    const value = Object.getOwnPropertyDescriptor(error, key)!.value
    try {
      // A circular diagnostic or BigInt must not prevent the reply.
      const json = JSON.stringify(value)
      if (json !== undefined) fields[key] = JSON.parse(json)
    } catch {
      continue
    }
  }
  return { name, message, stack, fields }
}

export class RemoteError extends Error {
  constructor(frame: ReturnType<typeof encode>) {
    super(frame.message)
    // Keep application-visible fields when another JSON transport forwards it.
    Object.defineProperty(this, 'message', { enumerable: true })
    this.name = frame.name
    if (typeof frame.stack === 'string') this.stack = frame.stack
    for (const [key, value] of Object.entries(frame.fields))
      if (!reserved.has(key))
        Object.defineProperty(this, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        })
  }
}

export function decode(value: unknown) {
  const frame = value as ReturnType<typeof encode>
  if (
    typeof frame?.message !== 'string' ||
    typeof frame.name !== 'string' ||
    !frame.fields ||
    typeof frame.fields !== 'object'
  )
    return new Error('Invalid remote error frame')
  return new RemoteError(frame)
}

export function install(socket: Transport, includeStack: boolean) {
  const pack = socket.pack
  socket.pack = function (frames) {
    // At this boundary Axon has already removed the local write callback.
    if (frames[0] instanceof Error) {
      const id = frames.at(-1)
      if (typeof id === 'string' && id.startsWith(capability)) {
        frames[0] = encode(frames[0], includeStack)
        frames[frames.length - 1] = '!' + id
      }
    }
    return pack.call(this, frames)
  }
}
