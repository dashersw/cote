# TypeScript and editor support

Cote ships JavaScript and its own declarations. Install `cote` alone. Remove
`@types/cote` when switching to this build, so your editor uses the bundled
definitions. JavaScript projects can use the same completions with no build
step. Add `// @ts-check` to a JavaScript file to see type errors as well.

## Importing cote

| Project | Import |
| --- | --- |
| JavaScript, CommonJS (`.cjs`) | `const cote = require('cote')` |
| JavaScript, ES modules (`.mjs`) | `import cote from 'cote'` |
| TypeScript, CommonJS (`.cts`) | `import cote from 'cote'` |
| TypeScript, ES modules (`.mts`) | `import cote from 'cote'` |

For `.ts` files, use the form that matches your project's module settings.
The examples below use `"module": "NodeNext"` in `tsconfig.json` and
`"type": "module"` in `package.json` so the client can use top-level
`await`. In CommonJS, put those calls in an async function.

In TypeScript, a plain
`const cote = require('cote')` can give you `any`. Use a typed import instead.
To get individual constructors, destructure the imported value.

```ts
import cote from 'cote'

const { Requester, Responder } = cote({ environment: 'production' })
```

## Share a contract between processes

Describe each operation with a function signature. Its argument is the
payload and its return type is the value the client receives after `await`.
Use `() => string` for a request with no payload. Share the type between
processes using `import type`.

The signature describes the messages on the network. A handler still needs
to be `async`, return a promise, or call the reply callback.

```ts
// contract.ts
export interface MathService {
  sum: (data: { a: number; b: number }) => { total: number }
  ping: () => string
}
```

```ts
// service.ts
import cote from 'cote'
import type { MathService } from './contract.js'

const math = cote.create<MathService>({ key: 'math' })
math.on('sum', async ({ a, b }) => ({ total: a + b }))
math.on('ping', (request, reply) => reply(null, 'pong'))
```

```ts
// client.ts
import cote from 'cote'
import type { MathService } from './contract.js'

const math = cote.create<MathService>({ key: 'math', timeout: 3000 })
try {
  const result = await math.send('sum', { a: 2, b: 3 })
  console.log(result.total) // 5
  console.log(await math.send('ping')) // pong
} finally {
  await cote.drain()
}
```

Try typing `math.send('` in your editor. It can suggest `sum` and `ping`.
The message name determines the payload, the handler's return value and the
result of `await`. A missing operand or a string in place of a number is a
compile-time error. Contracts add no runtime validation. Validate untrusted
messages at the service boundary.

When a payload is optional, the handler still receives the operation name.
For example, `lookup: (data?: { id: number }) => string` allows
`client.send('lookup')`, so the handler must check `request.id` before using it.

Check the error before using a callback result. A timeout supplies only an
error. TypeScript narrows the result after the error check.

```ts
math.send('sum', { a: 2, b: 3 }, (error, result) => {
  if (error) return console.error(error)
  console.log(result.total)
})
```

Without a shared contract, `cote.on()`, `cote.send()` and `cote.create()`
continue to accept dynamic message names. You can specify an expected return
type at the call site with `cote.send<number>('count')`.

## Components and Socket.IO

`Requester`, `PendingBalancedRequester` and `TimeBalancedRequester` all
accept the same contract as `Responder`. These constructors use the object
form of `send`. Switching between them changes how cote chooses a worker.
The payload and response types stay the same.

```ts
import cote from 'cote'
import type { MathService } from './contract.js'

const options = { key: 'math', routeByType: true }
const worker = new cote.Responder<MathService>({ ...options, name: 'worker' })
worker.on('sum', async ({ a, b }) => ({ total: a + b }))

const client = new cote.PendingBalancedRequester<MathService>({
  ...options, name: 'client', timeout: 3000,
})
const result = await client.send({ type: 'sum', a: 2, b: 3 })
console.log(result.total) // 5
```

Set `routeByType: true` on both sides to opt into handler-based routing.
`cote.create()` enables it automatically.

Pending balancing chooses the eligible peer with the fewest outstanding
calls. Time balancing distributes a cold burst by backlog, then weighs
recent latency against outstanding work and periodically samples another
peer. The timing metadata reports latency in milliseconds before weighting.

With a callback, `PendingBalancedRequester.send` returns the selected peer’s
ID when it dispatches immediately and `undefined` when it queues the request.
A `TimeBalancedRequester` callback can read `timing?.averageTime` from its
third argument on success. For a remote error with no result, the timing
object follows the error in the second argument. A local timeout has no
timing data. Both promise forms resolve to the handler’s result.

For publishers and subscribers, the argument describes the event payload.
There is no reply, so use `void` as the return type.

```ts
import cote from 'cote'

interface Events {
  paid: (data: { orderId: string; cents: number }) => void
}
const source = new cote.Publisher<Events>({ name: 'payments' })
const sink = new cote.Subscriber<Events>({ name: 'orders' })
sink.on('paid', ({ orderId, cents }) => console.log(orderId, cents))
```

Pass an event map as the second type argument to keep requests and events
separate. Both arguments are optional. Use `cote.create<never, Events>()`
for typed events with dynamic request names.

```ts
type Billing = { balance: () => { cents: number } }
const billing = cote.create<Billing, Events>({
  namespace: 'billing',
  respondsTo: ['balance'],
  broadcasts: ['paid'],
})
billing.on('balance', async () => ({ cents: 1200 }))
billing.subscribe('paid', ({ orderId }) => console.log(orderId))
billing.publisher.sock.sock.once('connect', () => {
  billing.publish('paid', { orderId: 'A42', cents: 500 })
})
```

Reading `billing.publisher` starts the lazy publisher. This example assumes a
single subscriber. The first connection does not guarantee that all subscribers
are ready. Once the publisher is listening, late subscribers miss earlier events.

### Sharing an event contract across publishers

Two Actors can publish the same topic to a standalone Subscriber. Share
the event map so both publishers agree on the payload and the subscriber
can identify the source without a type assertion.

```ts
import cote from 'cote'

type Payments = {
  paid: (payment: { source: 'Checkout' | 'Renewals'; orderId: string }) => void
}

const scope = { key: 'shop', namespace: 'billing' }
const receipts = new cote.Subscriber<Payments>({ ...scope, name: 'Receipts' })
receipts.on('paid', ({ source, orderId }) => console.log(source, orderId))

for (const source of ['Checkout', 'Renewals'] as const) {
  const actor = cote.create<never, Payments>({ ...scope, name: source })
  actor.publisher.sock.sock.once('connect', () => {
    actor.publish('paid', { source, orderId: source === 'Checkout' ? 'A42' : 'B17' })
  })
}
```

In this demo Receipts is the only subscriber. It receives both publications
in either order. The event map checks payloads at compile time. At runtime,
[publisher discovery and delivery](../README.md#receiving-events-from-multiple-publishers)
depend on the key, namespace, connection and topic.

### Socket.IO

`billing.sockend(io)` and `cote.sockend(io)` return a typed Sockend.
Sockend infers the Socket.IO event maps and socket data from your server.
For example, if your authentication middleware sets `socket.data.userId`,
you can attach it to every request before forwarding it.

```ts
import cote from 'cote'
import { Server } from 'socket.io'

type Incoming = { balance: (reply: (cents: number) => void) => void }
type Outgoing = { paid: (cents: number) => void }
const io = new Server<Incoming, Outgoing, {}, { userId: string }>()
const bridge = new cote.Sockend(io, { name: 'accounts' })
bridge.requesterTransformators.push((request, socket) => {
  request.userId = socket.data.userId
})
```

See [Sockend](../README.md#sockend) for the corresponding `respondsTo` and
`broadcasts` settings. Actors and Publishers both forward all events through
a matching Sockend when `broadcasts` is omitted or `undefined`. Set
`broadcasts: []` to keep events inside the service network.

## Discovery and configuration

Pass options to `cote(options)` for the process defaults. A component's second
argument overrides those defaults. Explicit options take precedence over
environment variables. Redis options are replaced as a group.

```ts
import cote from 'cote'

const options: cote.DiscoveryOptions = {
  environment: 'production',
  helloInterval: 1000,
  checkInterval: 3000,
  nodeTimeout: 5000,
}
const { Requester } = cote(options)
const client = new Requester({ name: 'checkout' }, { log: false })

client.discovery.on('added', (node, packet, remote) => {
  console.log(node.advertisement.name, packet.iid, remote.address)
})
```

Requesters, subscribers and Sockend start discovery during construction.
Responders, publishers and monitors start it after binding, so check
`component.discovery` before using it. Set `DISCOVERY_HOSTNAME` before
importing cote because node-discover reads it when its module loads.

Discovery events include all peers visible to discovery. Listen for
`cote:added` on the component to receive only matching peers. A local
`discovery.me` has no remote receive timestamp. Custom channel data passed
to a `discovery.join()` listener is `unknown` until you check its shape.

## Working on cote

Run `npm ci` to install dependencies and build the package. Run
`npm run build` after changing the source. `npm test -- --concurrency=1`
compiles and runs the integration suite. `npm run test:package` installs
a local tarball in a temporary project and checks all four import forms,
type errors and language-service completions.

For a heavier local run, use `npm run test:stress`. It kills a child
responder after 1,024 requests reach its handler, checks that none are
replayed, then verifies 2,048 new requests against a replacement. It also
runs 100,000 requests with 512 in flight and separate bursts of 8,000 to
10,000 requests. The throughput measurements use local sockets and four
responders in the caller's process. They are not production capacity estimates.
