import cote from 'cote'
import { strict as assert } from 'node:assert'
import {
  publish,
  Publisher,
  Requester,
  Responder,
  create,
  send,
  drain,
} from 'cote'
import { components } from 'cote/src/drain.js'
assert.equal(components.size, 0)
const api = cote({ log: false, port: 44000 + (process.pid % 10000) })
interface MathService {
  sum: (data: { a: number; b: number }) => number
  ping: () => string
}
const typed = api.create<MathService>({ key: 'esm', timeout: 5000 })
typed.on('sum', async ({ a, b }) => a + b).on('ping', async () => 'pong')
const handler = async ({ value }: { value: number }) => value * 2
api.on('double', handler)
try {
  assert.equal(
    await api.send<number>('double', { value: 4, __timeout: 5000 }),
    8
  )
  api.off('double', handler)
  const total = await typed.send('sum', { a: 2, b: 3 })
  assert.equal(total.toFixed(2), '5.00')
  assert.equal(await typed.send('ping'), 'pong')
} finally {
  await cote.drain()
}

assert.equal(Requester, cote.Requester)
assert.equal(Responder, cote.Responder)
assert.equal(create, cote.create)
assert.equal(send, cote.send)
assert.equal(drain, cote.drain)

assert.equal(publish, cote.publish)
assert.equal(Publisher, cote.Publisher)
assert.equal('publisher' in cote, false)
assert.equal('publisher' in (await import('cote')), false)
// @ts-expect-error The package has no named publisher instance.
assert.equal((await import('cote')).publisher, undefined)
// @ts-expect-error Only explicit actors expose their publisher.
assert.equal(cote.publisher, undefined)
const actor = create()
assert.ok(actor.publisher instanceof Publisher)
await drain()

import type { DiscoveryOptions, Advertisement } from 'cote/src/types.js'
export type LegacyConfig = [DiscoveryOptions, Advertisement]
