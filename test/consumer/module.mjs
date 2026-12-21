import cote from 'cote'
import assert from 'node:assert/strict'
import { components, drain, register, timeoutError } from 'cote/src/drain.js'
import { listen, notify } from 'cote/src/components/drain-protocol.js'
// @ts-check
cote({ log: false, port: 42000 + (process.pid % 10000) })
const client = cote.create({ timeout: 5000 })
client.on('ping', async () => 'pong')
try {
  assert.equal(await client.send('ping'), 'pong')
} finally {
  await cote.drain()
}

assert.equal(drain, cote.drain)
assert.ok(components instanceof Set)
for (const fn of [register, timeoutError, listen, notify])
  assert.equal(typeof fn, 'function')
