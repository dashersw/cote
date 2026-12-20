import createCote from '../src'
import test from 'ava'
import { fork } from 'child_process'
import path from 'path'
import r from 'randomstring'
const port = 20000 + (process.pid % 20000)
const cote = createCote({ log: false, helloInterval: 100, port })

function once(emitter: import('events').EventEmitter, event: string) {
  return new Promise(resolve => emitter.once(event, resolve))
}

function service(key: string, subset?: string) {
  return new cote.Responder({ name: 'service', key, subset })
}

test.afterEach.always(async () => {
  await cote.drain({ timeout: 2000 })
})

test.serial(
  'drain during startup is idempotent and stops new components',
  async t => {
    const key = r.generate()
    const responder = service(key)
    const publisher = new cote.Publisher({ name: 'publisher', key })
    const subscriber = new cote.Subscriber({ name: 'subscriber', key })
    const first = cote.drain()
    t.is(first, cote.drain())
    t.throws(() => service(key), { message: /during drain/ })
    await first
    t.true(responder.closed)
    t.true(publisher.closed)
    t.true(subscriber.closed)
    t.falsy(responder.discovery)
    await cote.drain()
  }
)

test.serial('rejects invalid deadlines without starting shutdown', async t => {
  for (const timeout of [-1, NaN, Infinity, 1.5, 2147483648]) {
    await t.throwsAsync(cote.drain({ timeout }), { instanceOf: RangeError })
  }
  t.truthy(service(r.generate()))
})

test.serial(
  'requesters reject new work and settle queued requests at deadline',
  async t => {
    const requester = new cote.Requester({ name: 'queued', key: r.generate() })
    const pending = t.throwsAsync(requester.send({ type: 'test' }), {
      code: 'COTE_DRAIN_TIMEOUT',
    })
    const callback = new Promise<NodeJS.ErrnoException>(resolve =>
      requester.send({ type: 'test' }, resolve)
    )
    const shutdown = cote.drain({ timeout: 100 })
    await Promise.resolve()
    await t.throwsAsync(requester.send({ type: 'new' }), {
      code: 'COTE_DRAINING',
    })
    await t.throwsAsync(shutdown, { code: 'COTE_DRAIN_TIMEOUT' })
    await pending
    t.is((await callback).code, 'COTE_DRAIN_TIMEOUT')
    t.is(requester.queued.size, 0)
    t.is(requester.pending, 0)
    const error = await new Promise<NodeJS.ErrnoException>(resolve =>
      requester.send({ type: 'new' }, resolve)
    )
    t.is(error.code, 'COTE_DRAINING')
  }
)

test.serial(
  'one deadline aborts an unanswered call and ignores a late reply',
  async t => {
    const key = r.generate()
    const responder = service(key)
    const requester = new cote.Requester({ name: 'caller', key })
    let release!: (...args: unknown[]) => void
    const started = new Promise<void>(resolve =>
      responder.on('hold', (req, cb) => {
        release = cb
        resolve()
      })
    )
    const call = t.throwsAsync(requester.send({ type: 'hold' }), {
      code: 'COTE_DRAIN_TIMEOUT',
    })
    await started
    await t.throwsAsync(cote.drain({ timeout: 100 }), {
      code: 'COTE_DRAIN_TIMEOUT',
    })
    await call
    release(null, 'late')
    t.is(requester.pending, 0)
    t.deepEqual(Object.keys(requester.sock.callbacks), [])
    t.false(responder.sock.server.listening)
  }
)

for (const Client of [
  cote.Requester,
  cote.PendingBalancedRequester,
  cote.TimeBalancedRequester,
]) {
  test.serial(
    Client.name + ' reroutes racing and subsequent requests exactly once',
    async t => {
      const key = r.generate()
      const first = service(key, 'a')
      const requester = new Client({ name: 'caller', key, timeout: 10000 })
      let release!: (...args: unknown[]) => void
      const started = new Promise<void>(resolve =>
        first.on('hold', (req, cb) => {
          release = cb
          resolve()
        })
      )
      first.on('work', () => t.fail('draining responder accepted new work'))
      const held = requester.send({ type: 'hold' })
      await started

      first.beginDrain()
      // Send synchronously, before TCP can deliver the drain announcement.
      const request = { type: 'work', __subset: 'a', id: 1 }
      const racing = requester.send(request)
      const wrong = service(key, 'b')
      wrong.on('work', () => t.fail('lost subset on retry'))
      const replacement = service(key, 'a')
      const seen: number[] = []
      replacement.on('work', async req => {
        seen.push(req.id)
        return req.id
      })
      t.is(await racing, 1)
      t.is(request.__subset, 'a')
      t.is(first.pending, 1)
      const next = await new Promise((resolve, reject) => {
        requester.send({ ...request, id: 2 }, (err, res) =>
          err ? reject(err) : resolve(res)
        )
      })
      t.is(next, 2)
      release(null, 'done')
      t.is(await held, 'done')
      t.deepEqual(seen, [1, 2])
      t.is(requester.pending, 0)
      first.close()
    }
  )
}

test.serial(
  'a rejected request expires in the queue without a matching replacement',
  async t => {
    const key = r.generate()
    const first = service(key)
    const requester = new cote.Requester({ name: 'client', key })
    first.on('ping', async () => 'ok')
    t.is(await requester.send({ type: 'ping' }), 'ok')
    first.beginDrain()
    await t.throwsAsync(requester.send({ type: 'ping', __timeout: 300 }), {
      message: 'Request timed out.',
    })
    t.is(requester.queued.size, 0)
    t.is(requester.pending, 0)
    first.close()
  }
)

test.serial('a lost connection never replays an accepted request', async t => {
  const key = r.generate()
  const responder = service(key)
  const requester = new cote.Requester({ name: 'caller', key })
  responder.on('work', () => responder.close())
  await t.throwsAsync(requester.send({ type: 'work' }), {
    message: 'lost connection',
  })
  t.is(requester.queued.size, 0)
})

test.serial(
  'a draining worker can call downstream and exits after delivering its reply',
  async t => {
    const key = r.generate()
    const downstream = service(key + '-next')
    downstream.on('next', async () => 'finished')
    const requester = new cote.Requester({
      name: 'caller',
      key,
      timeout: 15000,
    })
    const worker = fork(path.join(__dirname, 'fixtures/drain-worker.js'), [
      key,
      String(port),
    ])
    const exit = once(worker, 'exit')
    try {
      t.is(await requester.send({ type: 'work' }), 'finished')
      t.is(await exit, 0)
    } finally {
      if (worker.exitCode === null) worker.kill()
    }
  }
)

test.serial(
  'all responders stop together and finish independent callback and Promise handlers',
  async t => {
    const keys = [r.generate(), r.generate()]
    const responders = keys.map(key => service(key))
    const clients = keys.map(key => new cote.Requester({ name: 'caller', key }))
    let reply!: (...args: unknown[]) => void, release!: (value: string) => void
    const started = new Promise<void>(resolve =>
      responders[0].on('hold', (req, cb) => {
        reply = cb
        resolve()
      })
    )
    const otherStarted = new Promise<void>(resolve =>
      responders[1].on('hold', async () => {
        resolve()
        return new Promise(done => {
          release = done
        })
      })
    )
    const calls = clients.map(c => c.send({ type: 'hold' }))
    await Promise.all([started, otherStarted])
    const drain = cote.drain()
    t.true(responders.every(c => c.draining && !c.sock.server.listening))
    let flushed
    reply(null, 'first', (written: boolean) => {
      flushed = written
    })
    t.is(await calls[0], 'first')
    t.false(Boolean(clients[0].closed))
    release('second')
    t.is(await calls[1], 'second')
    await drain
    t.true(flushed)
    t.true(clients.every(c => c.closed))
  }
)

test.serial(
  'requester-only drain allows queued calls to reach their original timeout',
  async t => {
    const client = new cote.Requester({
      name: 'caller',
      key: r.generate(),
      timeout: 50,
    })
    const failed = t.throwsAsync(client.send({ type: 'unavailable' }), {
      message: 'Request timed out.',
    })
    await cote.drain()
    await failed
    t.true(client.closed)
    t.is(client.pending, 0)
  }
)

test.serial('an application error cannot trigger a retry', async t => {
  const key = r.generate()
  const responder = service(key)
  const client = new cote.Requester({ name: 'caller', key })
  let calls = 0
  responder.on('work', (req, cb) => {
    calls++
    cb({ __coteRejected: 'application value' })
  })
  const error = await new Promise(resolve =>
    client.send({ type: 'work' }, resolve)
  )
  t.deepEqual(error, { __coteRejected: 'application value' })
  t.is(calls, 1)
})

test.serial(
  'a replacement can reuse a draining port without inheriting its subset',
  async t => {
    const key = r.generate()
    const first = new cote.Responder({
      name: 'first',
      key,
      subset: 'old',
      port: 41000,
    })
    const client = new cote.Requester({ name: 'client', key })
    first.on('ping', async () => 'old')
    t.is(await client.send({ type: 'ping' }), 'old')
    first.beginDrain()
    await first.whenIdle()
    const replacement = new cote.Responder({
      name: 'replacement',
      key,
      subset: 'new',
      port: first.advertisement.port,
    })
    replacement.on('ping', async () => 'new')
    t.is(
      await client.send({ type: 'ping', __subset: 'new', __timeout: 5000 }),
      'new'
    )
    t.is(replacement.advertisement.port, first.advertisement.port)
    await t.throwsAsync(
      client.send({ type: 'ping', __subset: 'old', __timeout: 100 }),
      {
        message: 'Request timed out.',
      }
    )
  }
)

test.serial(
  'a burst racing shutdown reaches an already connected replacement once per call',
  async t => {
    const key = r.generate()
    const a = service(key)
    const b = service(key)
    const client = new cote.Requester({ name: 'caller', key, timeout: 5000 })
    const seen: number[] = []
    a.on('work', () => t.fail('late work reached the draining handler'))
    b.on('work', async req => {
      seen.push(req.id)
      return req.id
    })
    const connected = new Promise<void>(resolve => {
      client.sock.on('connect', () => {
        if (client.sock.socks.length === 2) resolve()
      })
    })
    await Promise.all([
      connected,
      once(a.sock, 'connect'),
      once(b.sock, 'connect'),
    ])
    a.beginDrain()
    const ids = Array.from({ length: 64 }, (_, i) => i)
    const results = await Promise.all(
      ids.map(id => client.send({ type: 'work', id }))
    )
    t.deepEqual(results, ids)
    t.deepEqual(
      seen.sort((a, b) => a - b),
      ids
    )
    t.is(client.pending, 0)
    await a.whenIdle()
    t.is(a.pending, 0)
  }
)
