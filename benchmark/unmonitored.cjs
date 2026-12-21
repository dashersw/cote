// node benchmark/unmonitored.cjs <release-dir> <pre-tracing-dir> <current-dir>
const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const duration = Number(process.env.MEASURE_MS || 800)
const warmup = Number(process.env.WARMUP_MS || 300)
const paths = process.argv.slice(2)
if (process.env.INTERLEAVE) {
  interleave().catch(e => {
    console.error(e)
    process.exit(1)
  })
} else if (paths.length > 1) {
  for (let i = 0; i < Number(process.env.ROUNDS || 9); i++) {
    const order = paths.map((_, j) => (i + j) % paths.length)
    if (paths.length > 2 && i % 2) order.reverse()
    for (const j of order) {
      const run = spawnSync(process.execPath, [__filename, resolve(paths[j])], {
        encoding: 'utf8',
        timeout: 30000 + 3 * (duration + warmup),
      })
      if (run.status !== 0) throw Error(run.stderr || String(run.error))
      console.log(
        JSON.stringify({ round: i, path: paths[j], ...JSON.parse(run.stdout) })
      )
    }
  }
} else
  measure(paths[0] || '.')
    .then(result => console.log(JSON.stringify(result)))
    .catch(e => {
      console.error(e)
      process.exit(1)
    })

async function setup(path, index = 0) {
  const cote = require(resolve(path))
  cote({
    port: 30000 + (process.pid % 10000) + index,
    environment: 'bench-' + process.pid + '-' + index,
    helloInterval: 100,
    log: false,
  })
  const rep = new cote.Responder({ name: 'rep', key: 'rpc' })
  rep.on('ping', ({ i }, reply) => reply(null, i))
  const req = new cote.Requester({ name: 'req', key: 'rpc' })
  const pub = new cote.Publisher({ name: 'pub', key: 'events' })
  const sub = new cote.Subscriber({ name: 'sub', key: 'events' })
  let done,
    received = 0
  sub.on('ping', ({ i }) => {
    assert.equal(i, received++)
    if (received === 256) done()
  })
  while (!req.sock.socks[0]?.id || !pub.sock.sock.socks.length) await delay(10)
  await delay(50)
  for (const c of [rep, req, pub, sub]) assert.equal(c.telemetry, undefined)
  function batchFor(size) {
    return size === 256
      ? () =>
          new Promise(resolve => {
            received = 0
            done = resolve
            for (let i = 0; i < size; i++) pub.publish('ping', { i })
          })
      : async () => {
          await Promise.all(
            Array.from({ length: size }, async (_, i) =>
              assert.equal(await req.send({ type: 'ping', i }), i)
            )
          )
        }
  }
  return {
    batchFor,
    async close() {
      for (const c of [rep, req, pub, sub]) assert.equal(c.telemetry, undefined)
      await cote.drain()
    },
  }
}

async function measure(path) {
  const bench = await setup(path)
  const result = {}
  for (const size of [1, 32, 256]) {
    const batch = bench.batchFor(size)
    const warm = performance.now()
    while (performance.now() - warm < warmup) await batch()
    result[size] = await sample(batch, size, duration)
  }
  await bench.close()
  return result
}

async function sample(batch, size, duration) {
  let n = 0
  const cpu = process.cpuUsage(),
    start = performance.now()
  do {
    await batch()
    n += size
  } while (performance.now() - start < duration)
  const elapsed = performance.now() - start,
    used = process.cpuUsage(cpu)
  return {
    rate: (n * 1000) / elapsed,
    cpu: (used.user + used.system) / n,
    n,
  }
}

// Alternate in one process to reduce bias from CPU frequency and load changes.
async function interleave() {
  const benches = []
  for (const path of paths) benches.push(await setup(path, benches.length))
  const rounds = Number(process.env.ROUNDS || 20)
  const results = Array.from({ length: rounds }, (_, round) =>
    paths.map(path => ({ path, round }))
  )
  for (const size of [1, 32, 256]) {
    const batches = benches.map(bench => bench.batchFor(size))
    for (const batch of batches) await sample(batch, size, warmup)
    for (let round = 0; round < rounds; round++) {
      for (let i = 0; i < paths.length; i++) {
        const j = (i + round) % paths.length
        results[round][j][size] = await sample(batches[j], size, duration)
      }
    }
  }
  for (const bench of benches) await bench.close()
  for (const result of results.flat()) console.log(JSON.stringify(result))
}
