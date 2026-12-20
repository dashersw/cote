import { setTimeout as delay } from 'node:timers/promises'
import type { ExecutionContext } from 'ava'
import type cote from '../../src'

export async function until(description: string, ready: () => boolean) {
  const deadline = Date.now() + 5000
  while (!ready()) {
    if (Date.now() >= deadline)
      throw new Error('Timed out waiting for ' + description)
    await delay(5)
  }
}

export function idle(
  t: ExecutionContext,
  client: Pick<cote.Requester, 'pending' | 'queued' | 'demand' | 'sock'>
) {
  t.is(client.pending, 0)
  t.is(client.queued.size, 0)
  t.is(client.demand.size, 0)
  t.deepEqual(Object.keys(client.sock.callbacks), [])
}

// Match the original scenarios' success/rejection pattern, including the
// exact payload. A network error must never count as an application rejection.
export async function checkBatch(
  t: ExecutionContext,
  client: cote.TimeBalancedRequester,
  first: number,
  size: number
) {
  const payloads = Array.from({ length: size }, (_, i) => [5, 2, first + i])
  const results = await Promise.allSettled(
    payloads.map(args => client.send({ type: 'test', args }))
  )
  for (const [i, result] of results.entries()) {
    const args = payloads[i]
    t.deepEqual(
      result,
      args[2] % 3 === 0
        ? { status: 'fulfilled', value: args }
        : { status: 'rejected', reason: args }
    )
  }
  idle(t, client)
}

export async function respond({ args }: { args: number[] }) {
  await delay(1 + (args[2] % 5))
  if (args[2] % 3) throw args
  return args
}
