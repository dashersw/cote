import makePeer from './helpers/peer'
import test from 'ava'
import cote from '../src'
import { decode } from '../src/components/error-protocol'
import { axon } from '../src/transport'
import { until } from './helpers/requests'
import { once } from 'node:events'

cote({
  port: 48000 + (process.pid % 10000),
  environment: 'errors-' + process.pid,
  helloInterval: 100,
  log: false,
})
test.afterEach.always(async () => {
  await cote.drain({ timeout: 2000 })
})

for (const Client of [
  cote.Requester,
  cote.PendingBalancedRequester,
  cote.TimeBalancedRequester,
]) {
  test.serial(
    Client.name + ' restores callback errors without consuming reply values',
    async t => {
      const rep = new cote.Responder({ name: 'worker' })
      const req = new Client({ name: 'caller', timeout: 2000 })
      const error = Object.assign(new TypeError('bad quantity'), {
        details: { quantity: -1 },
      })
      Object.defineProperty(error, 'code', { value: 'BAD_QTY' })
      error.stack = 'private path'
      let wrote = false
      rep.on('work', (_, reply) =>
        reply(error, 42, 'extra', () => {
          wrote = true
        })
      )
      const [err, value, extra] = await new Promise<any[]>(resolve =>
        req.send({ type: 'work' }, (...args) => resolve(args))
      )
      t.true(err instanceof Error)
      t.is(err.name, 'TypeError')
      t.is(err.message, 'bad quantity')
      t.is(err.code, 'BAD_QTY')
      t.deepEqual(err.details, { quantity: -1 })
      t.not(err.stack, 'private path')
      t.is(value, 42)
      t.is(extra, 'extra')
      t.is(JSON.parse(JSON.stringify(err)).message, 'bad quantity')
      await until('write callback', () => wrote)
      t.deepEqual(Object.keys(req.sock.callbacks), [])
      t.is(req.pending, 0)
    }
  )
}

test.serial(
  'Actor preserves opted-in remote stacks and safe fields across rejection',
  async t => {
    const service = cote.create({ name: 'worker' }, { sendErrorStack: true })
    const client = cote.create({ name: 'caller', timeout: 2000 })
    const error = Object.assign(new Error('declined'), {
      code: 403,
      extra: 1n,
      __coteMiss: true,
      missing: undefined,
    })
    Object.assign(error, { circular: error })
    Object.defineProperty(error, 'secret', {
      enumerable: true,
      get() {
        throw new Error('must not evaluate getters')
      },
    })
    service.on('charge', async () => {
      throw error
    })
    const err = await t.throwsAsync(client.send('charge', {}), {
      message: 'declined',
    })
    t.is(err.stack, error.stack)
    t.is((err as Error & { code: number }).code, 403)
    t.false('__coteMiss' in err)
    t.false('extra' in err)
    t.false('secret' in err)
    t.false('circular' in err)
  }
)

test.serial(
  'ordinary error-shaped data, strings and plain object rejections are unchanged',
  async t => {
    const service = new cote.Responder({ name: 'worker' })
    const client = new cote.Requester({ name: 'caller', timeout: 2000 })
    const payload = {
      name: 'Error',
      message: 'data',
      fields: {},
      __coteTrace: true,
    }
    service.on('data', async () => payload)
    service.on('reject', async () => {
      throw payload
    })
    service.on('string', async () => {
      throw 'legacy'
    })
    t.deepEqual(await client.send({ type: 'data' }), payload)
    t.deepEqual(
      await Promise.allSettled([
        client.send({ type: 'reject' }),
        client.send({ type: 'string' }),
      ]),
      [
        { status: 'rejected', reason: payload },
        { status: 'rejected', reason: 'legacy' },
      ]
    )
  }
)

test.serial(
  'legacy request ids still get the original enumerable fields only',
  async t => {
    const server = new cote.Responder({ name: 'worker' })
    server.on('fail', async () => {
      throw Object.assign(new Error('private'), { code: 42 })
    })
    await until('bound', () => !!server.discovery)
    const legacy = new axon.types.req()
    t.teardown(() => legacy.close())
    const connected = once(legacy, 'connect')
    legacy.connect(server.advertisement.port!, '127.0.0.1')
    const [peer] = await connected
    const id = legacy.id()
    const result = await new Promise(resolve => {
      legacy.callbacks[id] = Object.assign(resolve, { sock: peer })
      peer.write(legacy.pack([{ type: 'fail' }, id]))
    })
    t.deepEqual(result, { code: 42 })
  }
)

test.serial(
  'a legacy responder echoes upgraded ids without changing the result',
  async t => {
    const legacy = new axon.types.rep()
    t.teardown(() => legacy.close())
    legacy.on('message', (_, reply) => reply(new Error('lost on old wire')))
    const bound = once(legacy, 'bind')
    legacy.bind(0)
    await bound
    const address = legacy.server.address() as import('node:net').AddressInfo
    const req = new cote.Requester({ name: 'caller', timeout: 2000 })
    const node = makePeer('legacy')
    node.advertisement.port = address.port
    req.onAdded(node)
    await until('connected', () => !!req.sock.socks[0]?.id)
    t.deepEqual(await Promise.allSettled([req.send({ type: 'fail' })]), [
      { status: 'rejected', reason: {} },
    ])
  }
)

test('malformed error frames cannot overwrite prototypes or routing controls', t => {
  t.is(decode(null).message, 'Invalid remote error frame')
  const err = decode({
    name: 'DomainError',
    message: 'bad',
    fields: JSON.parse(
      '{"__proto__":{"bad":true},"constructor":"bad","__coteMiss":true,"message":"spoof","code":7}'
    ),
  })
  t.true(err instanceof Error)
  t.is(err.message, 'bad')
  t.false('bad' in err)
  t.false('__coteMiss' in err)
})

test.serial(
  'unencodable replies return an error and release pending work',
  async t => {
    const { pack } = await import('../src/components/framing.js')
    const { install } = await import('../src/components/error-protocol.js')
    const rep = new cote.Responder({ name: 'worker' })
    rep.sock.pack = frames => pack(frames, 1024)
    install(rep.sock, true)
    const req = new cote.Requester({ name: 'caller', timeout: 1500 })
    rep.on('big', async () => 'x'.repeat(2048))
    rep.on('invalid', (_, reply) => reply(null, 1n))
    rep.on('ping', async () => 'pong')
    for (const type of ['big', 'invalid']) {
      await t.throwsAsync(req.send({ type }), {
        message: 'Response serialization failed',
      })
      t.is(await req.send({ type: 'ping' }), 'pong')
      await until('responder idle', () => rep.pending === 0)
    }
  }
)

test.serial(
  'a failed fallback releases the responder and reports a failed write once',
  t => {
    const rep = new cote.Responder({ name: 'worker' })
    const writes: boolean[] = []
    rep.on('work', (_, reply) =>
      reply(null, 1n, (written: boolean) => writes.push(written))
    )
    const attempts: unknown[] = []
    rep.receive({ type: 'work' }, value => {
      attempts.push(value)
      throw new RangeError('frame too large')
    })
    t.is(attempts.length, 2)
    t.is((attempts[1] as Error).message, 'Response serialization failed')
    t.deepEqual(writes, [false])
    t.is(rep.pending, 0)
  }
)

test.serial(
  'oversized stale route advertisements keep the correlated miss',
  async t => {
    const { pack } = await import('../src/components/framing.js')
    const rep = new cote.Responder({ name: 'worker', routeByType: true })
    rep.advertisement.messages = Array.from(
      { length: 120 },
      (_, i) => 'action-' + i
    )
    const sent: unknown[] = []
    rep.receive({ type: 'removed', __coteRoute: 'r1' }, (value, written) => {
      pack([value, 'r1'], 1024)
      sent.push(value)
      written?.(true)
    })
    t.deepEqual(sent, [{ __coteMiss: 'r1', messages: [], partial: true }])
    t.is(rep.pending, 0)
  }
)

for (const oversized of [true, false])
  test.serial(
    oversized
      ? 'an oversized miss leaves unrelated routes available before discovery refresh'
      : 'regression full stale advertisement cannot loop a missed operation',
    async t => {
      const { pack } = await import('../src/components/framing.js')
      const rep = new cote.Responder({
        name: 'worker',
        key: 'isolated',
        routeByType: true,
      })
      rep.on('ping', async () => 'pong')
      rep.sock.pack = frames => pack(frames, 1024)
      await until('ready', () => !!rep.discovery)
      rep.advertisement.messages = !oversized
        ? ['removed', 'ping']
        : Array.from({ length: 120 }, (_, i) => 'action-' + i)
      const client = new cote.Requester({
        name: 'client',
        routeByType: true,
        timeout: 3000,
      })
      const node = makePeer('stale')
      Object.assign(node.advertisement, {
        port: rep.advertisement.port,
        routeByType: true,
        messages: ['removed', 'ping'],
      })
      client.onAdded(node)
      await until('connected', () => !!client.sock.socks[0]?.id)
      const pending = client.send({ type: 'removed' })
      const result = Promise.allSettled([pending])
      await until('miss queued', () => client.queued.size === 1)
      t.is(await client.send({ type: 'ping' }), 'pong')
      rep.on('removed', async () => 42)
      client.updateRoute(client.sock.socks[0].route!, node.advertisement)
      t.deepEqual(await result, [{ status: 'fulfilled', value: 42 }])
    }
  )

test.serial(
  'invalid JSON replies are rejected locally before malformed AMP reaches the client',
  async t => {
    const rep = new cote.Responder({ name: 'worker' })
    const req = new cote.Requester({ name: 'client', timeout: 2000 })
    rep.on('invalid', (_, reply) => reply(null, Symbol()))
    rep.on('valid', async () => 42)
    await t.throwsAsync(req.send({ type: 'invalid' }), {
      message: 'Response serialization failed',
    })
    t.is(await req.send({ type: 'valid' }), 42)
  }
)

for (const asyncHandler of [false, true])
  test.serial(
    'invalid failure reasons reject ' +
      (asyncHandler ? 'async' : 'sync') +
      ' requests without invoking functions',
    async t => {
      const rep = new cote.Responder({ name: 'service' })
      const client = new cote.Requester({ name: 'client', timeout: 3000 })
      let invoked = false
      const reasons = [
        undefined,
        null,
        false,
        0,
        '',
        NaN,
        Infinity,
        -Infinity,
        () => {
          invoked = true
        },
      ]
      rep.on('fail', ({ index }) => {
        const reason = reasons[index]
        if (asyncHandler) return Promise.reject(reason)
        throw reason
      })
      const results = await Promise.allSettled(
        reasons.map((_, index) => client.send({ type: 'fail', index }))
      )
      t.false(invoked)
      for (const result of results) {
        t.true(
          result.status === 'rejected' &&
            result.reason instanceof Error &&
            result.reason.message === 'Handler failed without a usable error'
        )
      }
      t.is(rep.pending, 0)
      t.is(client.pending, 0)
    }
  )
