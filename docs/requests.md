# Routing requests with cote

A checkout service needs a price and a delivery date. Two warehouses can
quote a price, but only one knows about delivery dates. The client can ask
for either without knowing which warehouse to contact.

Run this example as a single script, or put each instance in its own process
with the same key and namespace.

```js
const cote = require('cote')
const scope = { key: 'shop', namespace: 'orders' }
const east = cote.create({ ...scope, name: 'east' })
const west = cote.create({ ...scope, name: 'west' })
const checkout = cote.create({ ...scope, name: 'checkout', timeout: 3000 })

east.on('quote', async () => ({ warehouse: 'east', cents: 850 }))
east.on('pickup', async () => 'Desk 2')

west.on('quote', async () => ({ warehouse: 'west', cents: 900 }))
west.on('delivery', async () => 'Friday')

async function run() {
  console.log(await checkout.send('pickup'))   // Desk 2
  console.log(await checkout.send('delivery')) // Friday
  console.log(await checkout.send('quote'))    // east or west
  console.log(await checkout.send('quote'))    // the other warehouse
}

run().catch(console.error).finally(() => cote.drain())
```

## Choosing a handler

| Request | East | West | Selection |
| --- | --- | --- | --- |
| `pickup` | Yes | No | East |
| `delivery` | No | Yes | West |
| `quote` | Yes | Yes | Round robin across connected matches |

The first two calls connect checkout to both warehouses. If you ask for a
quote first, the first available warehouse may answer before the other
connects. Once both are connected, pickup and delivery requests leave the
quote rotation alone.

A name identifies a service in logs. The environment, key and namespace
determine which services discover one another. Within that group, cote
filters by the requested subset and handler before balancing. Each request
type and subset has its own rotation.

## Directed requests with subsets

Suppose both warehouses can quote a price, but an order must ship from
the west. Keep the same key and namespace. Give each warehouse a `subset`
when creating it, then choose the target with `__subset` on each call.

```js
const cote = require('cote')
const scope = { key: 'shop', namespace: 'orders' }
const checkout = cote.create({ ...scope, name: 'Checkout', timeout: 3000 })

for (const region of ['east', 'west']) {
  const warehouse = cote.create({ ...scope, name: region, subset: region })
  warehouse.on('quote', async ({ sku }) => ({ sku, region }))
}

async function run() {
  console.log(await checkout.send('quote', { sku: 'A42', __subset: 'west' }))
  console.log(await checkout.send('quote', { sku: 'A42', __subset: 'east' }))
  console.log(await checkout.send('quote', { sku: 'A42' })) // either region
}

run().catch(console.error).finally(() => cote.drain())
```

Add more warehouses to `west` and cote balances directed calls among the
eligible western warehouses. If none are available, the call queues until a
match appears or the timeout expires. A request without a subset can reach
any eligible warehouse, so use a separate key or namespace when the two
groups must never share traffic.

## Changing handlers while running

Keep the function reference if you plan to remove a handler.

```js
const returns = async ({ orderId }) => ({ orderId, accepted: true })
west.on('return', returns)
await checkout.send('return', { orderId: 42 })
west.off('return', returns)
```

Run this snippet inside `run()` above. When a handler disappears between
discovery and dispatch, the responder can reject the request before
execution. The requester then looks for another match within the original
deadline. A lost connection after dispatch does not trigger an automatic
retry because the handler may already have run.

Set `timeout` on the instance or pass `__timeout` in the request payload
to bound the entire wait in milliseconds. Without a timeout, a request
can stay queued indefinitely when no handler is available.

## Adopting the API in an existing service

Standalone Requesters and Responders retain their original defaults.
Set `routeByType: true` on both sides to use handler routing with those
constructors. Sockend still uses `respondsTo` independently.

A responder without handler metadata can receive a request when no
connected responder advertises a match. If older services handle only
some request types, use a separate key during migration.

Use [graceful shutdown](../README.md#graceful-shutdown) to finish active
requests before the process exits. Calling `close()` on a created instance
closes only that instance immediately.
