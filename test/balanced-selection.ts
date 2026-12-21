import { until } from './helpers/requests'
import test from 'ava'
import { Socket } from 'node:net'
import sinon from 'sinon'
import cote from '../src'
import Component from '../src/components/component'
import type { Peer } from '../src/transport'

const {
  Requester,
  Subscriber,
  PendingBalancedRequester,
  TimeBalancedRequester,
} = cote({ log: false, port: 45000 + (process.pid % 10000) })

test('balanced requesters inherit monitoring and configuration directly from Requester', t => {
  for (const Type of [Requester, Subscriber]) {
    t.is(Object.getPrototypeOf(Type.prototype), Component.prototype)
    t.true(Object.hasOwn(Type.prototype, 'onMonitorAdded'))
    t.true(Object.hasOwn(Type, 'setEnvironment'))
  }
  for (const Type of [PendingBalancedRequester, TimeBalancedRequester]) {
    t.is(Object.getPrototypeOf(Type.prototype), Requester.prototype)
    t.is(
      Type.prototype.onMonitorInterval,
      Requester.prototype.onMonitorInterval
    )
    t.is(Type.setUseHostNames, Requester.setUseHostNames)
  }
})

test('pending balancing recounts outstanding requests and preserves peer IDs', t => {
  const client = new PendingBalancedRequester({ name: 'pending' })
  t.teardown(() => client.close())
  const a: Peer = new Socket()
  const b: Peer = new Socket()
  const peers = [a, b]
  t.is(client.selectSocket(peers), a)
  const id = a.uuid
  t.truthy(id)
  client.sock.callbacks.first = Object.assign(() => {}, { sock: a })
  t.is(client.selectSocket(peers), b)
  t.not(b.uuid, id)
  client.sock.callbacks.second = Object.assign(() => {}, { sock: b })
  delete client.sock.callbacks.first
  t.is(client.selectSocket(peers), a)
  t.is(a.uuid, id)
  t.deepEqual([a.count, b.count], [0, 1])
  delete client.sock.callbacks.second
})

test.serial(
  'time balancing includes pending latency and expires samples only after the cutoff',
  t => {
    const clock = sinon.useFakeTimers({ now: 20000, toFake: ['Date'] })
    t.teardown(() => clock.restore())
    const client = new TimeBalancedRequester({ name: 'timed' })
    t.teardown(() => client.close())
    const a: Peer = new Socket()
    const b: Peer = new Socket()
    const peers = [a, b]
    t.is(client.selectSocket(peers), a)
    const complete = client.trackResponse(a)
    clock.tick(5)
    t.is(client.selectSocket(peers), b)
    client.trackResponse(b)
    clock.tick(15)
    const result: unknown[] = ['response']
    complete(result)
    t.deepEqual(result, ['response', { averageTime: 0 }])
    t.is(client.selectSocket(peers), b)
    t.deepEqual([a.average, b.average], [20, 15])
    clock.tick(client.CALCULATION_TIMEOUT - 20)
    t.is(client.selectSocket(peers), a)
    t.deepEqual([a.average, b.average], [20, client.CALCULATION_TIMEOUT - 5])
    clock.tick(1)
    t.is(client.selectSocket(peers), a)
    t.deepEqual(a.samples, [])
    t.is(a.average, 0)
    t.is(b.samples?.length, 1)
    client.requestId = client.MAX_REQUESTS
    // Exploration skips latency recalculation. With a single eligible peer
    // we can check the sampling path without depending on randomness.
    const before = b.average
    clock.tick(1)
    t.is(client.selectSocket([b]), b)
    t.is(b.average, before)
    t.is(client.selectSocket(peers), a)
    t.is(b.average, client.CALCULATION_TIMEOUT - 3)
  }
)

test('pending callback replacement and repeated removal never leak or double decrement', t => {
  const client = new PendingBalancedRequester({ name: 'replace' })
  t.teardown(() => client.close())
  const a: Peer = new Socket(),
    b: Peer = new Socket()
  const table = client.sock.callbacks
  table.id = Object.assign(() => {}, { sock: a })
  table.id = Object.assign(() => {}, { sock: b })
  t.deepEqual([a.count, b.count], [0, 1])
  delete table.id
  delete table.id
  t.is(b.count, 0)
})

test.serial(
  'time balancing distributes a cold burst and ignores expired completions',
  t => {
    const clock = sinon.useFakeTimers({ now: 100, toFake: ['Date'] })
    t.teardown(() => clock.restore())
    const client = new TimeBalancedRequester({ name: 'cold' })
    t.teardown(() => client.close())
    client.MAX_REQUESTS = 10000
    const peers: Peer[] = [
      new Socket(),
      new Socket(),
      new Socket(),
      new Socket(),
    ]
    const callbacks = Array.from({ length: 4000 }, () =>
      client.trackResponse(client.selectSocket(peers))
    )
    t.deepEqual(
      peers.map(p => p.samples!.length),
      [1000, 1000, 1000, 1000]
    )
    clock.tick(client.CALCULATION_TIMEOUT + 1)
    client.selectSocket(peers)
    callbacks[0]([])
    client.trackResponse(peers[0])
    clock.tick(5)
    client.selectSocket(peers)
    t.is(peers[0].average, 5)
  }
)

test.serial(
  'time balancing prefers fast replies but spills a growing queue to the slower peer',
  t => {
    const clock = sinon.useFakeTimers({ now: 100, toFake: ['Date'] })
    t.teardown(() => clock.restore())
    const client = new TimeBalancedRequester({ name: 'warm' })
    t.teardown(() => client.close())
    client.MAX_REQUESTS = 10000
    const peers: Peer[] = [new Socket(), new Socket()]
    const fast = client.trackResponse(client.selectSocket(peers))
    const slow = client.trackResponse(client.selectSocket(peers))
    clock.tick(5)
    fast([])
    clock.tick(15)
    slow([])
    t.is(client.selectSocket(peers), peers[0])
    const counts = [0, 0]
    const due = Array.from(
      { length: 120 },
      () => [] as Array<(args: unknown[]) => void>
    )
    for (let i = 0; i < 100; i++) {
      for (const finish of due[i]) finish([])
      for (let j = 0; j < 10; j++) {
        const selected = client.selectSocket(peers)
        counts[peers.indexOf(selected)]++
        due[i + (selected === peers[0] ? 5 : 20)].push(
          client.trackResponse(selected)
        )
      }
      clock.tick(1)
    }
    t.true(counts[0] > 4 * counts[1])
    t.true(counts[1] > 10)
  }
)

for (const reason of ['route miss', 'drain']) {
  test.serial(
    'audit regression time balancing removes a rejected attempt on ' + reason,
    async t => {
      const options = {
        name: t.title,
        key: t.title,
        routeByType: true,
        timeout: 3000,
      }
      const services = [
        new cote.Responder({ ...options }),
        new cote.Responder({ ...options }),
      ]
      const handle = async () => 42
      for (const service of services) service.on('work', handle)
      const client = new TimeBalancedRequester({ ...options })
      t.teardown(() => {
        client.close()
        for (const service of services) service.close()
      })
      await until(
        'two eligible responders',
        () =>
          client.sock.socks.filter(p => p.id && p.matches?.('work')).length ===
          2
      )
      const [first, second] = client.sock.socks
      const retiring = services.find(s => s.discovery!.me.id === first.id)!
      // Dispatch before the requester receives the updated advertisement or drain notice.
      if (reason === 'drain') retiring.beginDrain()
      else retiring.off('work', handle)
      t.is(await client.send({ type: 'work' }), 42)
      t.is(client.pending, 0)
      t.deepEqual(first.samples, [])
      t.is(second.samples!.length, 1)
      t.truthy(second.samples![0].end)
      client.selectSocket([first, second])
      t.is(first.average, 0)
    }
  )
}

test.serial(
  'audit regression late and out-of-order rejections preserve other samples',
  t => {
    const clock = sinon.useFakeTimers({ now: 100, toFake: ['Date'] })
    t.teardown(() => clock.restore())
    const client = new TimeBalancedRequester({ name: t.title })
    t.teardown(() => client.close())
    const peer = client.selectSocket([new Socket()])
    const expired = client.trackResponse(peer)
    clock.tick(client.CALCULATION_TIMEOUT + 1)
    client.selectSocket([peer])
    const declined = client.trackResponse(peer)
    const completed = client.trackResponse(peer)
    clock.tick(5)
    completed([])
    clock.tick(20)
    expired([], true)
    declined([], true)
    clock.tick(10)
    client.selectSocket([peer])
    t.is(peer.samples!.length, 1)
    t.is(peer.average, 5)
  }
)
