import test from 'ava'
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import cote from '../src'
import { until } from './helpers/requests'
import type { PeerNode } from '../src/components/discovery'

const environment = 'restart-' + process.pid
const port = 32000 + (process.pid % 10000)
cote({ environment, port, helloInterval: 80, log: false })
const workers = new Set<ChildProcess>()
async function stop(child: ChildProcess) {
  if (!workers.has(child)) return
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
}
test.afterEach.always(async () => {
  await Promise.all([...workers].map(stop))
  await cote.drain({ timeout: 3000 })
})
async function start(key: string, mode: string, tcp: number) {
  return (await prepare(key, mode, tcp))()
}
async function prepare(key: string, mode: string, tcp: number) {
  const child = fork(path.join(__dirname, 'fixtures/restart-worker.js'), [
    environment,
    String(port),
    key,
    mode,
    String(tcp),
  ])
  workers.add(child)
  child.once('exit', () => workers.delete(child))
  const [ready] = await once(child, 'message', {
    signal: AbortSignal.timeout(20000),
  })
  if (ready !== 'ready') throw new Error('Unexpected worker message')
  return async () => {
    child.send('bind')
    const [bound] = await once(child, 'message', {
      signal: AbortSignal.timeout(5000),
    })
    if (bound !== tcp)
      throw new Error('Expected port ' + tcp + ', got ' + bound)
    return child
  }
}
const base = 16000 + (process.pid % 10000)
for (const reuse of [true, false]) {
  test.serial(
    'Actor crash and restart on ' + (reuse ? 'same' : 'changed') + ' port',
    async t => {
      const key = t.title
      const client = cote.create({ key, timeout: 5000 })
      const first = await start(key, 'rpc', base)
      t.deepEqual(await client.send('version', { id: 0 }), {
        id: 0,
        pid: first.pid,
      })
      const bind = await prepare(key, 'rpc', reuse ? base : base + 1)
      const started = once(first, 'message', {
        signal: AbortSignal.timeout(5000),
      })
      const lost = t.throwsAsync(client.send('hold'), {
        message: 'lost connection',
      })
      t.is((await started)[0], 'started')
      await stop(first)
      await lost
      const ids = Array.from({ length: 64 }, (_, i) => i)
      const replies = Promise.all(ids.map(id => client.send('version', { id })))
      const [next] = await Promise.all([bind(), replies])
      t.deepEqual(
        await replies,
        ids.map(id => ({ id, pid: next.pid }))
      )
      t.is(client.requester!.pending, 0)
    }
  )
}
test.serial(
  'cached lazy route cannot send to another process reusing a dead port',
  async t => {
    const key = t.title
    const client = new cote.Requester({
      name: 'lazy',
      key,
      lazy: true,
      routeByType: true,
      timeout: 5000,
    })
    const first = await start(key, 'rpc', base)
    await until('cached route', () => client.routes.size === 1)
    const bindOther = await prepare(key + '-other', 'rpc', base)
    const bind = await prepare(key, 'rpc', base + 1)
    await stop(first)
    await bindOther()
    t.is(client.routes.size, 1)
    const reply = client.send({ type: 'version', id: 42 })
    const [next] = await Promise.all([bind(), reply])
    t.deepEqual(await reply, { id: 42, pid: next.pid })
  }
)
test.serial(
  'subscriber rejects a delayed hello for a port reused by another publisher',
  async t => {
    const key = t.title
    const client = cote.create({ key })
    const events: unknown[] = []
    client.subscribe('changed', event => events.push(event))
    const sub = client.subscriber!
    const first = await start(key, 'pub', base)
    await until('first publisher', () => !!sub.sock.sock.socks[0]?.id)
    const old: PeerNode = sub.discovery.nodes[sub.sock.sock.socks[0].id!]
    first.send(1)
    await until('first event', () => events.length === 1)
    await stop(first)
    await until('disconnected', () => sub.sock.sock.socks.length === 0)
    const other = await start(key + '-other', 'pub', base)
    // Replay an authentic delayed advertisement after the previous entry expired.
    const rejected = once(sub.sock.sock, 'socket close', {
      signal: AbortSignal.timeout(5000),
    })
    delete sub.discovery.nodes[old.id]
    sub.discovery.broadcast.emit(
      'hello',
      old,
      { iid: old.id, pid: old.processId, hostName: old.hostName },
      { address: old.address, port: old.port }
    )
    await once(sub.sock.sock, 'connect', { signal: AbortSignal.timeout(5000) })
    const [closed] = await rejected
    t.falsy(closed.id)
    const next = await start(key, 'pub', base + 1)
    await until('new publisher', () =>
      sub.sock.sock.socks.some(s => s.remotePort === base + 1 && !!s.id)
    )
    const published = once(other, 'message', {
      signal: AbortSignal.timeout(5000),
    })
    other.send(2)
    t.deepEqual((await published)[0], { published: 2 })
    next.send(3)
    await until('new event', () =>
      events.some(e => (e as { id: number }).id === 3)
    )
    t.deepEqual(events, [
      { id: 1, pid: first.pid },
      { id: 3, pid: next.pid },
    ])
    t.is(sub.sock.sock.socks.length, 1)
  }
)

test.serial(
  'same-port publisher restart before the old TCP close is processed',
  async t => {
    const key = t.title
    const client = cote.create({ key })
    const events: unknown[] = []
    client.subscribe('changed', event => events.push(event))
    const sub = client.subscriber!
    const first = await start(key, 'pub', base)
    await until('first publisher', () => !!sub.sock.sock.socks[0]?.id)
    const previous = sub.sock.sock.socks[0]
    // Hold a real publication in the read buffer so FIN is processed after discovery.
    previous.pause()
    first.send(1)
    await until('buffered message', () => previous.readableLength > 0)
    await stop(first)
    const next = await start(key, 'pub', base)
    await until('replacement discovered', () =>
      Object.values(sub.discovery.nodes).some(
        n =>
          n.id !== previous.id &&
          n.advertisement.key === sub.advertisement.key &&
          n.advertisement.axon_type === 'pub-emitter'
      )
    )
    t.true(sub.sock.sock.socks.includes(previous))
    previous.resume()
    await until('replacement connected', () =>
      sub.sock.sock.socks.some(s => !!s.id && s.id !== previous.id)
    )
    next.send(2)
    await until('replacement event', () => events.length === 2)
    t.deepEqual(events, [
      { id: 1, pid: first.pid },
      { id: 2, pid: next.pid },
    ])
  }
)
