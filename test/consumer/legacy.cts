// Existing applications used named imports and per-method event generics
// from @types/cote, without a shared service contract.
import {
  Requester,
  Responder,
  Publisher,
  Subscriber,
  Monitor,
  type Event,
  type Component,
} from 'cote'
import assert from 'node:assert/strict'

interface Lookup extends Event {
  id: number
}
const options = { log: false, port: 48000 + (process.pid % 10000) }
const callerOptions = { name: 'caller', timeout: 5000 }
const caller = new Requester(callerOptions, options)
const worker = new Responder({ name: 'worker' }, options)
const components: Component[] = [caller, worker]
worker.on<Lookup>('lookup', async ({ id }: Lookup) => ({ name: 'user-' + id }))
const query: Lookup = { type: 'lookup', id: 42 }
async function run() {
  try {
    const result = await caller.send<Lookup>(query)
    assert.equal(result.name, 'user-42')
    await new Promise<void>((resolve, reject) =>
      caller.send<Lookup>(query, (error, reply) => {
        if (error) return reject(error)
        assert.equal(reply.name, 'user-42')
        resolve()
      })
    )
  } finally {
    components.forEach(c => c.close())
  }
}
void run()

export function register(pub: Publisher, sub: Subscriber) {
  sub.on<Lookup>('changed', event => event.id.toFixed())
  pub.publish<Lookup>('changed', query)
  new Monitor({ name: 'monitor', port: '9999' })
}
