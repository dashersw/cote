import test from 'ava'
import { setTimeout as delay } from 'node:timers/promises'
import cote from '../src'
import { idle, until } from './helpers/requests'
import lifecycle from '../src/drain'

cote({
  log: false,
  helloInterval: 100,
  port: 41000 + (process.pid % 10000),
  environment: 'stress-' + process.pid,
})

const ids = (count: number) => Array.from({ length: count }, (_, i) => i)
const sorted = (values: number[]) => values.slice().sort((a, b) => a - b)
function worker(key: string, name: string, subset?: string) {
  return new cote.Responder({ key, name, subset, routeByType: true })
}

test.afterEach.always(async t => {
  await cote.drain({ timeout: 3000 })
  t.is(lifecycle.components.size, 0)
})

for (const Client of [
  cote.Requester,
  cote.PendingBalancedRequester,
  cote.TimeBalancedRequester,
]) {
  function client(key: string) {
    return new Client({ name: 'caller', key, routeByType: true, timeout: 6000 })
  }

  test.serial(
    Client.name +
      ' correlates 512 mixed callback and promise replies out of order',
    async t => {
      const q = client(t.title)
      const seen: number[] = []
      const calls = ids(512)
      const counts = new Map<number, number>()
      for (const n of ids(4)) {
        worker(t.title, String(n)).on('echo', async ({ id }) => {
          seen.push(id)
          await delay(1 + ((id * 7) % 17))
          if (id % 11 === 0) throw { failed: id }
          return { id }
        })
      }
      await until(
        'four eligible peers',
        () => q.sock.socks.filter(s => s.matches?.('echo')).length === 4
      )
      const outcomes = await Promise.allSettled(
        calls.map(id => {
          const msg = { type: 'echo', id }
          if (id % 2 === 0) return q.send(msg)
          return new Promise((resolve, reject) =>
            q.send(msg, (err, value) => {
              counts.set(id, (counts.get(id) || 0) + 1)
              if (err) reject(err)
              else resolve(value)
            })
          )
        })
      )
      t.deepEqual(
        outcomes,
        calls.map(id =>
          id % 11 === 0
            ? { status: 'rejected', reason: { failed: id } }
            : { status: 'fulfilled', value: { id } }
        )
      )
      t.deepEqual(sorted(seen), calls)
      t.is(counts.size, 256)
      t.true([...counts.values()].every(count => count === 1))
      idle(t, q)
    }
  )

  test.serial(
    Client.name +
      ' loses only the 64 accepted calls on a failed peer and recovers',
    async t => {
      const q = client(t.title)
      const lost = worker(t.title, 'lost', 'x')
      const healthy = worker(t.title, 'healthy', 'y')
      const accepted: number[] = []
      const processed: number[] = []
      const calls = ids(64)
      lost.on('job', ({ id }) => {
        accepted.push(id)
      })
      healthy.on('job', async ({ id }) => {
        processed.push(id)
        return id
      })
      const failures = Promise.allSettled(
        calls.map(id => q.send({ type: 'job', id, __subset: 'x' }))
      )
      await until(
        'all calls accepted before disconnect',
        () => accepted.length === calls.length
      )
      // A matching replacement must already be reachable when the peer
      // disappears, otherwise this test cannot detect accidental replay.
      const replacement = worker(t.title, 'replacement', 'x')
      const replaced: number[] = []
      replacement.on('job', async ({ id }) => {
        replaced.push(id)
        return id + 100
      })
      await until(
        'replacement ready before disconnect',
        () =>
          q.sock.socks.filter(s => s.subset === 'x' && s.matches?.('job'))
            .length === 2
      )
      const successes = Promise.all(
        calls.map(id => q.send({ type: 'job', id, __subset: 'y' }))
      )
      lost.close()
      const results = await failures
      for (const result of results) {
        if (result.status !== 'rejected')
          throw new Error('an accepted request was replayed')
        t.true(result.reason instanceof Error)
        t.is(result.reason.message, 'lost connection')
      }
      t.deepEqual(sorted(accepted), calls)
      t.deepEqual(await successes, calls)
      t.deepEqual(sorted(processed), calls)
      idle(t, q)
      t.deepEqual(replaced, [])
      t.deepEqual(
        await Promise.all(
          calls.map(id => q.send({ type: 'job', id, __subset: 'x' }))
        ),
        calls.map(id => id + 100)
      )
      t.deepEqual(sorted(replaced), calls)
      idle(t, q)
    }
  )

  test.serial(
    Client.name +
      ' preserves operation and subset when overlapping advertisements change',
    async t => {
      const q = client(t.title)
      const left = worker(t.title, 'left', 'x')
      const right = worker(t.title, 'right', 'y')
      const seen: number[] = []
      for (const [w, side] of [
        [left, 'x'],
        [right, 'y'],
      ] as const) {
        w.on('shared', async ({ id }) => {
          seen.push(id)
          return side
        })
      }
      const calls = ids(240)
      const replies = Promise.all(
        calls.map(id =>
          q.send({
            id,
            type: id % 3 === 0 ? 'later::' + id : 'shared',
            __subset: id % 2 ? 'x' : 'y',
          })
        )
      )
      await until(
        'only missing wildcard operations remain',
        () => q.pending === 80 && q.queued.size === 80
      )
      left.on('later::*', async ({ id }) => {
        seen.push(id)
        return 'x'
      })
      await until(
        'second subset remains queued',
        () => q.pending === 40 && q.queued.size === 40
      )
      right.on('later::**', async ({ id }) => {
        seen.push(id)
        return 'y'
      })
      t.deepEqual(
        await replies,
        calls.map(id => (id % 2 ? 'x' : 'y'))
      )
      t.deepEqual(sorted(seen), calls)
      idle(t, q)
    }
  )
}

test.serial(
  'stale replies after 96 timeouts cannot settle a new generation of calls',
  async t => {
    const q = new cote.Requester({ name: 'q', key: t.title, timeout: 5000 })
    const w = worker(t.title, 'slow')
    const late: Array<() => void> = []
    w.on('work', ({ id, slow }, reply) => {
      if (slow) late.push(() => reply(null, 'stale'))
      else reply(null, id)
    })
    t.is(await q.send({ type: 'work', id: 1 }), 1)
    const calls = ids(96)
    const outcomes = await Promise.allSettled(
      calls.map(id => q.send({ type: 'work', id, slow: true, __timeout: 400 }))
    )
    t.is(late.length, calls.length)
    for (const outcome of outcomes) {
      t.like(outcome, {
        status: 'rejected',
        reason: { message: 'Request timed out.' },
      })
    }
    idle(t, q)
    const next = Promise.all(calls.map(id => q.send({ type: 'work', id })))
    for (const send of late) send()
    t.deepEqual(await next, calls)
    await until('all writes complete', () => w.pending === 0)
    idle(t, q)
  }
)

test.serial(
  'lazy actors discard expired demand before a late handler arrives',
  async t => {
    const actor = cote.create({ key: t.title, timeout: 5000 })
    const expired = ids(96)
    const outcomes = await Promise.allSettled(
      expired.map(id => actor.send('late', { id, __timeout: 60 }))
    )
    for (const result of outcomes)
      t.like(result, {
        status: 'rejected',
        reason: { message: 'Request timed out.' },
      })
    idle(t, actor.requester!)
    const seen: number[] = []
    actor.on('late', async ({ id }) => {
      seen.push(id)
      return id
    })
    const fresh = expired.map(id => id + 1000)
    t.deepEqual(
      await Promise.all(fresh.map(id => actor.send('late', { id }))),
      fresh
    )
    t.deepEqual(sorted(seen), fresh)
    idle(t, actor.requester!)
  }
)

test.serial(
  'a drain deadline rejects 256 queued calls and clears demand for 16 operations',
  async t => {
    const actor = cote.create({ key: t.title, timeout: 5000 })
    const calls = ids(256)
    const results = Promise.allSettled(
      calls.map(id => actor.send('missing' + (id % 16), { id }))
    )
    const q = actor.requester!
    t.is(q.demand.size, 16)
    t.is(q.queued.size, calls.length)
    const drain = cote.drain({ timeout: 80 })
    t.is(cote.drain(), drain)
    await t.throwsAsync(drain, { code: 'COTE_DRAIN_TIMEOUT' })
    for (const result of await results)
      t.like(result, {
        status: 'rejected',
        reason: { code: 'COTE_DRAIN_TIMEOUT' },
      })
    idle(t, q)
    t.true(actor.closed)
  }
)

test.serial(
  'parallel drain preserves 128 accepted replies and rejects new work',
  async t => {
    const q = new cote.Requester({
      name: 'q',
      key: t.title,
      timeout: 5000,
      routeByType: true,
    })
    const workers = ids(4).map(n => worker(t.title, String(n)))
    const release: Array<() => void> = []
    for (const w of workers)
      w.on('job', ({ id }, reply) => {
        release.push(() => reply(null, id))
      })
    await until(
      'four workers',
      () => q.sock.socks.filter(s => s.matches?.('job')).length === 4
    )
    const calls = ids(128)
    const batch = Promise.all(calls.map(id => q.send({ type: 'job', id })))
    await until('all handlers blocked', () => release.length === calls.length)
    const drain = cote.drain({ timeout: 5000 })
    t.true(workers.every(w => w.draining && w.pending >= 32))
    t.throws(() => worker(t.title, 'unexpected'), { message: /during drain/ })
    for (const send of release.reverse()) send()
    t.deepEqual(await batch, calls)
    await drain
    t.true(workers.every(w => w.closed && w.pending === 0))
    idle(t, q)
  }
)

test.serial(
  'retired local responders cannot supply new or cached routes',
  async t => {
    const server = worker(t.title, 'old')
    server.on('version', async () => 'old')
    const client = new cote.Requester({
      name: 'lazy',
      key: t.title,
      routeByType: true,
      lazy: true,
    })
    await until('route discovered', () => client.routes.size > 0)
    const [route] = client.routes.values()
    server.close()
    client.demand.set('version', 1)
    client.connectRoute(route)
    t.falsy(route.connecting)
    await cote.drain({ timeout: 3000 })

    const next = new cote.Requester({
      name: 'new',
      key: t.title,
      routeByType: true,
    })
    next.discovery.broadcast.emit(
      'hello',
      route.node,
      {
        event: 'hello',
        pid: route.node.processId,
        iid: route.node.id,
        hostName: route.node.hostName,
      },
      { address: route.node.address, port: route.node.port }
    )
    t.false(next.routes.has(route.node.id))
    t.false(route.node.id in next.discovery.nodes)
  }
)

test.serial(
  'repeated default actor restarts isolate four generations of 64 concurrent requests',
  async t => {
    for (const generation of ids(4)) {
      cote.on('version', async ({ id }) => ({ id, generation }))
      const calls = ids(64)
      t.deepEqual(
        await Promise.all(
          calls.map(id => cote.send('version', { id, __timeout: 5000 }))
        ),
        calls.map(id => ({ id, generation }))
      )
      await cote.drain({ timeout: 3000 })
      t.is(lifecycle.components.size, 0)
    }
  }
)

test.serial(
  '128 concurrent fan-outs keep identical operations isolated across namespaces',
  async t => {
    const options = { key: t.title, timeout: 6000 }
    const gateway = cote.create({ ...options, namespace: 'gateway' })
    const regions = ['east', 'west', 'central']
    const seen = regions.map(() => [] as number[])
    const backends = regions.map((namespace, i) => {
      const backend = cote.create({ ...options, namespace })
      backend.on('read', async ({ id }) => {
        seen[i].push(id)
        await delay((id + i) % 7)
        return namespace + '-' + id
      })
      return backend
    })
    gateway.on('read', async ({ id }) =>
      Promise.all(backends.map(b => b.send('read', { id })))
    )
    const calls = ids(128)
    const replies = await Promise.all(
      calls.map(id => gateway.send('read', { id }))
    )
    t.deepEqual(
      replies,
      calls.map(id => regions.map(name => name + '-' + id))
    )
    for (const rows of seen) t.deepEqual(sorted(rows), calls)
    for (const actor of [gateway, ...backends]) idle(t, actor.requester!)
  }
)
