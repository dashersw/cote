import c from '../dist/compat/src/index.js'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
// Opt-in local load test. Only the child created below is killed.
const port = Number(process.argv[2]) || 32000 + (process.pid % 15000)
c({ log: false, port, environment: 'load' + port, helloInterval: 150 })
async function wait(f: () => boolean) {
  let n = 0
  while (!f()) {
    if (++n > 500) throw Error('not ready')
    await delay(20)
  }
}
const ad = { name: 'test', timeout: 45000, routeByType: true }
if (process.send) {
  const w = new c.Responder({ ...ad, key: 'kill' })
  const ids: number[] = []
  w.on('hold', ({ id }) => {
    ids.push(id)
    if (ids.length === 1024) process.send!(ids)
  })
  process.on('disconnect', () => process.exit())
} else {
  const idle = (q: c.Requester) => {
    assert.equal(q.pending, 0)
    assert.equal(q.queued.size, 0)
    assert.equal(Object.keys(q.sock.callbacks).length, 0)
  }
  const child = fork(import.meta.filename, [String(port)])
  try {
    const q = new c.Requester({ ...ad, key: 'kill' })
    const ready = once(child, 'message', { signal: AbortSignal.timeout(15000) })
    const batch = Promise.allSettled(
      Array.from({ length: 1024 }, (_, id) => q.send({ type: 'hold', id }))
    )
    const [accepted] = await ready
    assert.deepEqual(
      accepted.sort((a: number, b: number) => a - b),
      Array.from({ length: 1024 }, (_, i) => i)
    )
    const seen: number[] = []
    const backup = new c.Responder({ ...ad, key: 'kill' })
    backup.on('hold', async ({ id }) => {
      seen.push(id)
      return id
    })
    await wait(() => q.sock.socks.filter(s => s.matches?.('hold')).length === 2)
    const exit = once(child, 'exit')
    child.kill('SIGKILL')
    assert.equal((await exit)[1], 'SIGKILL')
    for (const item of await batch) {
      assert.equal(item.status, 'rejected')
      assert.equal(item.reason.message, 'lost connection')
    }
    idle(q)
    const fresh = Array.from({ length: 2048 }, (_, i) => i + 1024)
    assert.deepEqual(
      await Promise.all(fresh.map(id => q.send({ type: 'hold', id }))),
      fresh
    )
    assert.deepEqual(
      seen.sort((a, b) => a - b),
      fresh
    )
    idle(q)
    console.log('SIGKILL 1024 lost, 2048 recovered, no replay')
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill()
    await c.drain()
  }
  for (const [Client, total, limit] of [
    [c.Requester, 100000, 512],
    [c.Requester, 10000, 10000],
    [c.PendingBalancedRequester, 30000, 256],
    [c.TimeBalancedRequester, 30000, 256],
    [c.PendingBalancedRequester, 8000, 8000],
    [c.TimeBalancedRequester, 8000, 8000],
  ] as const) {
    try {
      const key = Client.name + '-' + total
      const q = new Client({ ...ad, key })
      const seen = new Uint32Array(total),
        lat: number[] = [],
        counts = [0, 0, 0, 0]
      for (let i = 0; i < 4; i++) {
        const w = new c.Responder({ ...ad, key })
        w.on('work', async ({ id }) => {
          counts[i]++
          seen[id]++
          return id
        })
      }
      await wait(
        () => q.sock.socks.filter(s => s.matches?.('work')).length === 4
      )
      const start = performance.now()
      let next = 0
      const lanes = Array.from({ length: limit }, async () => {
        while (next < total) {
          const id = next++,
            s = performance.now()
          assert.equal(await q.send({ type: 'work', id }), id)
          lat.push(performance.now() - s)
        }
      })
      const enqueue = performance.now() - start
      await Promise.all(lanes)
      const elapsed = performance.now() - start
      assert(seen.every(x => x === 1))
      idle(q)
      if (limit === total) {
        // Exploration can move a few calls between equally loaded peers.
        assert(
          counts.every(n => Math.abs(n - total / counts.length) <= 5),
          String(counts)
        )
      } else if (Client !== c.Requester) {
        assert(Math.max(...counts) < total * 0.75, String(counts))
      }
      lat.sort((a, b) => a - b)
      console.log(key, {
        limit,
        elapsed: Math.round(elapsed),
        initialDispatchMs: Math.round(enqueue),
        rps: Math.round((total * 1000) / elapsed),
        p99ms: Math.ceil(lat[Math.floor(total * 0.99)]),
        counts,
      })
    } finally {
      await c.drain()
    }
  }
}
