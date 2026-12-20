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
