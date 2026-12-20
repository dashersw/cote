// @ts-check
import cote from 'cote'
import assert from 'node:assert/strict'
cote({ log: false, port: 42000 + (process.pid % 10000) })
const client = cote.create({ timeout: 5000 })
client.on('ping', async () => 'pong')
try {
  assert.equal(await client.send('ping'), 'pong')
} finally {
  await cote.drain()
}
