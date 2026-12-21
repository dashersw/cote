import type { Peer, Transport } from '../transport'

export class FrameSizeError extends RangeError {}

export function frameLimit(value?: string) {
  const bytes = value === undefined ? 0xffffffff : Number(value)
  if (!Number.isInteger(bytes) || bytes < 1024 || bytes > 0xffffffff)
    throw new RangeError(
      'COTE_MAX_FRAME_BYTES must be an integer from 1024 to 4294967295'
    )
  return bytes
}
export const maxFrame = frameLimit(process.env.COTE_MAX_FRAME_BYTES)

// Recheck only failed frames so valid messages are decoded exactly once.
function invalidJson(frame: Buffer) {
  let offset = 1
  while (offset < frame.length) {
    const length = frame.readUInt32BE(offset)
    offset += 4
    if (length >= 2 && frame[offset] === 106 && frame[offset + 1] === 58) {
      try {
        JSON.parse(frame.toString('utf8', offset + 2, offset + length))
      } catch {
        return true
      }
    }
    offset += length
  }
  return false
}

// AMP v1: low nibble = argument count, then uint32 BE length + bytes per argument.
// Grow only as bytes arrive. A length supplied by a peer never drives allocation.
function reader(peer: Peer, receive: (frame: Buffer) => void) {
  let pending: Buffer | undefined
  let used = 0
  return (chunk: Buffer) => {
    let bytes = chunk
    if (pending) {
      const size = used + chunk.length
      if (size > pending.length) {
        const larger = Buffer.alloc(
          Math.max(size, Math.min(maxFrame, pending.length * 2))
        )
        pending.copy(larger, 0, 0, used)
        pending = larger
      }
      chunk.copy(pending, used)
      bytes = pending.subarray(0, size)
    }
    let start = 0
    frames: while (start < bytes.length) {
      const meta = bytes[start]
      if (meta >>> 4 !== 1) return peer.destroy()
      let offset = start + 1
      let binary = false
      for (let i = meta & 15; i > 0; i--) {
        if (offset + 4 > bytes.length) break frames
        const length = bytes.readUInt32BE(offset)
        offset += 4
        if (offset - start + length > maxFrame) return peer.destroy()
        if (offset + length > bytes.length) break frames
        // Axon exposes raw binary as a Buffer view, while j: and s: become JS values.
        if (
          length < 2 ||
          bytes[offset + 1] !== 58 ||
          (bytes[offset] !== 106 && bytes[offset] !== 115)
        )
          binary = true
        offset += length
      }
      let frame: Buffer
      if (binary) {
        frame = Buffer.alloc(offset - start)
        bytes.copy(frame, 0, start, offset)
      } else {
        frame =
          start === 0 && offset === bytes.length
            ? bytes
            : bytes.subarray(start, offset)
      }
      try {
        receive(frame)
      } catch (error) {
        // Axon invokes application callbacks inside the decoder. Only handle
        // a SyntaxError here when the frame itself contains malformed JSON.
        if (error instanceof SyntaxError && invalidJson(frame))
          return peer.destroy()
        throw error
      }
      start = offset
    }
    used = bytes.length - start
    if (!used) pending = undefined
    else if (!pending || start) {
      pending = Buffer.alloc(used)
      bytes.copy(pending, 0, start)
    }
  }
}

// Axon represents omitted arguments as null. Other top-level values that
// stringify to undefined cannot be decoded by a JSON receiver.
export function jsonBody(value: unknown) {
  const body = JSON.stringify(value === undefined ? null : value)
  if (body === undefined) throw new TypeError('Value is not JSON serializable')
  return body
}

// Encode into one allocation instead of allocating and copying each argument.
export function pack(frames: unknown[], limit = maxFrame) {
  if (frames.length > 15)
    throw new RangeError('AMP supports at most 15 arguments')
  const parts = new Array<string | Buffer>(frames.length)
  let size = 1 + 4 * frames.length
  for (let i = 0; i < frames.length; i++) {
    const value = frames[i]
    const part = Buffer.isBuffer(value)
      ? value
      : typeof value === 'string'
        ? 's:' + value
        : 'j:' + jsonBody(value)
    parts[i] = part
    size += Buffer.byteLength(part)
  }
  if (size > limit)
    throw new FrameSizeError('AMP frame exceeds COTE_MAX_FRAME_BYTES')
  const out = Buffer.alloc(size)
  out[0] = 16 | parts.length
  let offset = 1
  for (const part of parts) {
    const length =
      typeof part === 'string'
        ? out.write(part, offset + 4)
        : part.copy(out, offset + 4)
    out.writeUInt32BE(length, offset)
    offset += 4 + length
  }
  return out
}

export function install(socket: Transport) {
  socket.pack = pack
  socket.addSocket = peer => {
    socket.socks.push(peer)
    peer.on('data', reader(peer, socket.onmessage(peer)))
  }
}

// The framing reader has already checked every length and isolated binary
// frames. Decode compact text publications without intermediate Buffer views.
// Delegate other AMP layouts (including batches and control frames) to Axon.
export function compactReader(
  sub: import('../transport').SubSocket,
  fallback: (frame: Buffer) => void
) {
  return (frame: Buffer) => {
    const traced = frame[0] === 0x13
    if (!traced && frame[0] !== 0x12) return fallback(frame)
    const topicEnd = 5 + frame.readUInt32BE(1)
    const dataStart = topicEnd + 4
    const dataEnd = dataStart + frame.readUInt32BE(topicEnd)
    if (
      topicEnd < 7 ||
      frame.readUInt16BE(5) !== 0x733a ||
      dataEnd - dataStart < 2 ||
      frame[dataStart + 1] !== 58 ||
      (frame[dataStart] !== 106 && frame[dataStart] !== 115) ||
      (traced &&
        (frame.length - dataEnd !== 114 ||
          frame.readUInt16BE(dataEnd + 4) !== 0x733a))
    )
      return fallback(frame)
    const topic = frame.toString('utf8', 7, topicEnd)
    const text = frame.toString('utf8', dataStart + 2, dataEnd)
    const data = frame[dataStart] === 106 ? JSON.parse(text) : text
    const marker = traced ? frame.toString('utf8', dataEnd + 6) : undefined
    for (const listener of sub.listeners) {
      const match = listener.re.exec(topic)
      if (!match) continue
      if (!traced) {
        if (match.length === 2) listener.fn.call(sub, match[1], data)
        else listener.fn.call(sub, ...match.slice(1), data)
      } else if (match.length === 2)
        listener.fn.call(sub, match[1], data, marker)
      else listener.fn.call(sub, ...match.slice(1), data, marker)
    }
  }
}

// Cache one topic header per publisher. Never retain a payload or reuse a
// buffer handed to a socket. Legacy envelopes and binary use the generic packer.
export function publicationEncoder(limit = maxFrame) {
  let last: string | undefined
  let header: Buffer
  return (frames: unknown[]) => {
    const topic = frames[0],
      value = frames[1],
      marker = frames[2]
    if (
      typeof topic !== 'string' ||
      topic.length > 1024 ||
      Buffer.isBuffer(value) ||
      !(
        frames.length === 2 ||
        (frames.length === 3 && typeof marker === 'string')
      )
    )
      return pack(frames, limit)
    if (topic !== last) {
      header = pack([topic], limit)
      last = topic
    }
    const prefix = header
    const string = typeof value === 'string'
    const body = string ? value : jsonBody(value)
    const bytes = Buffer.byteLength(body)
    const extra = typeof marker === 'string' ? 6 + Buffer.byteLength(marker) : 0
    const size = prefix.length + 6 + bytes + extra
    if (size > limit)
      throw new FrameSizeError('AMP frame exceeds COTE_MAX_FRAME_BYTES')
    const out = Buffer.alloc(size)
    prefix.copy(out)
    out[0] = 16 | frames.length
    const offset = prefix.length
    out.writeUInt32BE(bytes + 2, offset)
    out.writeUInt16BE(string ? 0x733a : 0x6a3a, offset + 4)
    out.write(body, offset + 6)
    if (typeof marker === 'string') {
      const start = size - extra
      out.writeUInt32BE(extra - 4, start)
      out.writeUInt16BE(0x733a, start + 4)
      out.write(marker, start + 6)
    }
    return out
  }
}
