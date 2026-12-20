import createCote from '../src'
import test from './helpers/test'
import { checkBatch, respond, until } from './helpers/requests'
import r from 'randomstring'

const { TimeBalancedRequester, Responder } = createCote({
  environment: r.generate(),
  helloInterval: 100,
  log: false,
})

test('Supports disconnection', async t => {
  const key = r.generate()
  const requester = new TimeBalancedRequester({
    name: 'caller',
    key,
    timeout: 5000,
  })
  requester.CALCULATION_TIMEOUT = 1000
  const dropped = ['first', 'second'].map(name => new Responder({ name, key }))
  for (const worker of dropped)
    worker.sock.once('connect', () => worker.close())
  const survivor = new Responder({ name: 'survivor', key })
  survivor.on('test', req => respond({ args: req.args }))
  await until(
    'two disconnects and one surviving socket',
    () =>
      dropped.every(worker => worker.closed) &&
      requester.sock.socks.length === 1 &&
      !!survivor.discovery &&
      requester.sock.socks[0].id === survivor.discovery.me.id
  )
  for (const worker of dropped) t.true(worker.closed)
  for (let i = 0; i < 10; i += 2) await checkBatch(t, requester, i, 2)
})
