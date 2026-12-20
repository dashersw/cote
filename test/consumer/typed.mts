import cote from 'cote'
import { strict as assert } from 'node:assert'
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
