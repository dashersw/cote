const { randomBytes } = require('crypto')

// Keep synchronous UUIDs available on Node versions before crypto.randomUUID.
module.exports = function id() {
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}
