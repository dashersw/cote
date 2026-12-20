import createCote from '../src'
import test from './helpers/test'
import { checkBatch, respond, until } from './helpers/requests'
import r from 'randomstring'

const { TimeBalancedRequester, Responder } = createCote({
  environment: r.generate(),
  helloInterval: 100,
  log: false,
})

test('Supports multiple responders with promise and disconnection', async t => {
  const key = r.generate()
  const requester = new TimeBalancedRequester({
    name: 'caller',
    key,
    timeout: 5000,
  })
  requester.CALCULATION_TIMEOUT = 1000
  const workers = ['first', 'second', 'third', 'fourth'].map(
    name => new Responder({ name, key })
  )
  const seen: number[] = []
  for (const worker of workers)
    worker.on('test', req => {
      seen.push(req.args[2])
      return respond({ args: req.args })
    })
  const connected = (count: number) =>
    requester.sock.socks.filter(s => s.id && s.writable).length === count
  await until('four connected responders', () => connected(4))
  workers[2].close()
  await until('first disconnect', () => connected(3))
  for (let i = 0; i < 30; i += 5) {
    if (i === 10) {
      workers[0].close()
      await until('second disconnect', () => connected(2))
    }
    await checkBatch(t, requester, i, 5)
  }
  t.true(workers[0].closed)
  t.true(workers[2].closed)
  t.deepEqual(
    seen.sort((a, b) => a - b),
    Array.from({ length: 30 }, (_, i) => i)
  )
})
