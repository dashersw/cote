import { Socket } from 'node:net'
import test from 'ava'
import { axon } from '../src/transport'
import { install, pack, frameLimit } from '../src/components/framing'

test('AMP preserves Axon bytes and reads complete frames without copying', t => {
  const socket = new axon.types.req()
  const frames = [
    ['message::é', '😀', Buffer.from([1, 2]), null, undefined, { a: 1 }],
    ['id'],
    [Buffer.alloc(0), 'end'],
    [null, 42, 's:'],
  ]
  const expected = frames.map(f => socket.pack(f))
  install(socket)
  t.deepEqual(
    frames.map(f => socket.pack(f)),
    expected
  )
  const all = Buffer.allocUnsafeSlow(Buffer.concat(expected).length)
  Buffer.concat(expected).copy(all)
  const got: Buffer[] = []
  socket.onmessage = () => frame => got.push(frame)
  const peer = new Socket()
  socket.addSocket(peer)
  peer.emit('data', all)
  t.deepEqual(got, expected)
  t.is(got[1].buffer, all.buffer)
  peer.destroy()
})

test('AMP accepts every TCP split and byte-at-a-time delivery', t => {
  const socket = new axon.types.req()
  const frames = [
    socket.pack([]),
    socket.pack(['a', Buffer.alloc(0)]),
    socket.pack(['🧪', 42]),
    socket.pack(['done']),
  ]
  const all = Buffer.concat(frames)
  install(socket)
  for (let i = 1; i <= all.length; i++) {
    const got: Buffer[] = []
    socket.onmessage = () => frame => got.push(frame)
    const peer = new Socket()
    socket.addSocket(peer)
    if (i === all.length)
      for (const byte of all) peer.emit('data', Buffer.from([byte]))
    else {
      peer.emit('data', all.subarray(0, i))
      peer.emit('data', all.subarray(i))
    }
    t.deepEqual(got, frames)
    peer.destroy()
  }
})

test('binary frames cannot read or overwrite adjacent TCP messages', t => {
  const socket = new axon.types.req()
  install(socket)
  const frames = [
    socket.pack([Buffer.from([1, 2, 3])]),
    socket.pack(['secret']),
  ]
  for (const split of [0, 3, 6]) {
    const got: Buffer[] = []
    socket.onmessage = () => frame => got.push(frame)
    const peer = new Socket()
    socket.addSocket(peer)
    const chunk = Buffer.concat(frames)
    peer.emit('data', chunk.subarray(0, split))
    peer.emit('data', chunk.subarray(split))
    t.is(got[0].buffer.byteLength, frames[0].length)
    new Uint8Array(got[0].buffer).fill(0)
    t.deepEqual(got[1], frames[1])
    peer.destroy()
  }
})
test('invalid headers and oversized declared lengths close only the offending connection', t => {
  const socket = new axon.types.req()
  install(socket)
  for (const bytes of [
    [0x21],
    [0x11, 255, 255, 255, 255],
    [0x12, 0, 0, 0, 0, 255, 255, 255, 255],
  ]) {
    const peer = new Socket()
    socket.onmessage = () => () => t.fail('invalid frame dispatched')
    socket.addSocket(peer)
    for (const byte of bytes) peer.emit('data', Buffer.from([byte]))
    t.true(peer.destroyed)
    peer.destroy()
  }
  t.throws(() => socket.pack(Array(16).fill(0)), { instanceOf: RangeError })
})

test('frame limits reject invalid configuration and oversized writes before allocation', t => {
  t.is(frameLimit(undefined), 0xffffffff)
  t.is(frameLimit('67108864'), 67108864)
  for (const value of ['Infinity', '0', '-1', '1.5', '4294967296', 'NaN'])
    t.throws(() => frameLimit(value), { instanceOf: RangeError })
  t.throws(() => pack(['🧪'], 10), { instanceOf: RangeError })
  t.is(pack(['🧪'], 11).length, 11)
})

test('plain publications decode directly and preserve Axon argument shapes', async t => {
  const { compactReader } = await import('../src/components/framing.js')
  const sub = new axon.types['sub-emitter']()
  const seen: unknown[][] = []
  sub.on('message::*', (...args) => seen.push(args))
  sub.on('message::paid', (...args) => seen.push(args))
  const read = compactReader(sub, () =>
    t.fail('plain text went through the generic decoder')
  )
  read(pack(['message::paid', { amount: 42 }]))
  read(pack(['message::ü', '€']))
  t.deepEqual(seen, [['paid', { amount: 42 }], [{ amount: 42 }], ['ü', '€']])
})

test('publisher encoder keeps Axon bytes when changing topics, payloads and trace formats', async t => {
  const { publicationEncoder } = await import('../src/components/framing.js')
  const encode = publicationEncoder()
  const ax = new axon.types.req()
  t.throws(() => publicationEncoder(1024)(['message::é', '😀'.repeat(260)]), {
    instanceOf: RangeError,
  })
  const topic = 'message::🚀'
  for (const args of [
    [topic, null],
    [topic, { a: 1 }],
    [topic, undefined],
    [topic, '😀', 'a'.repeat(108)],
    ['other', 42],
    [topic, ''],
    [topic, Buffer.from([1, 2])],
    [topic, 1, { id: 'x' }],
    [topic],
  ]) {
    t.deepEqual(encode(args), ax.pack(args))
  }
})

test('nested publication inside toJSON cannot change the outer wire topic', async t => {
  const { publicationEncoder } = await import('../src/components/framing.js')
  const encode = publicationEncoder()
  const event = {
    toJSON() {
      encode(['different', 1])
      return 'value'
    },
  }
  t.deepEqual(encode(['outer', event]), pack(['outer', event]))
})

test('invalid JSON values never produce undecodable frames', async t => {
  const { publicationEncoder } = await import('../src/components/framing.js')
  for (const value of [
    Symbol('unsupported'),
    () => undefined,
    { toJSON: () => undefined },
  ]) {
    t.throws(() => pack([value]), { instanceOf: TypeError })
    t.throws(() => publicationEncoder()(['message::event', value]), {
      instanceOf: TypeError,
    })
  }
})

test('malformed legacy JSON closes its peer while application syntax errors escape', t => {
  const socket = new axon.types.req()
  const legacy = socket.pack([null, Symbol('unsupported'), 'id'])
  install(socket)
  for (const frame of [
    legacy,
    pack(['message::tick', Buffer.from('j:hello')]),
  ]) {
    const peer = new Socket()
    socket.addSocket(peer)
    peer.emit('data', frame)
    t.true(peer.destroyed)
  }
  const appError = new SyntaxError('application')
  socket.onmessage = () => () => {
    throw appError
  }
  const good = new Socket()
  socket.addSocket(good)
  t.is(
    t.throws(() => good.emit('data', pack(['message::tick', { valid: true }]))),
    appError
  )
  t.false(good.destroyed)
  good.destroy()
})
