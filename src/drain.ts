import type Component from './components/component'
import type Requester from './components/requester'

export interface DrainOptions {
  timeout?: number
}

const components = new Set<Component>()
let shutdown: Promise<void> | null

function timeoutError() {
  return Object.assign(new Error('Drain timed out.'), {
    code: 'COTE_DRAIN_TIMEOUT',
  })
}

function drain({ timeout = 10000 }: DrainOptions = {}) {
  if (shutdown) return shutdown
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 2147483647) {
    return Promise.reject(new RangeError('Invalid drain timeout'))
  }

  const current = [...components]
  const requesters = current.filter((c): c is Requester => c.type === 'req')
  const responders = current.filter(c => c.type === 'rep')
  let timer: NodeJS.Timeout
  const deadline = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => reject(timeoutError()), timeout)
  })

  // Stop ingress synchronously. Handlers can still use outgoing connections.
  for (const component of current) {
    if (component.type !== 'req' && component.type !== 'pub-emitter') {
      component.beginDrain()
    }
  }

  async function finish() {
    if (responders.some(c => c.pending)) {
      await Promise.all(responders.map(c => c.whenIdle()))
    }
    for (const requester of requesters) requester.beginDrain()
    await Promise.all(requesters.map(c => c.whenIdle()))
  }

  shutdown = Promise.race([finish(), deadline]).finally(() => {
    clearTimeout(timer)
    for (const requester of requesters) requester.draining = true
    for (const requester of requesters) {
      if (requester.pending) requester.abortPending()
    }
    for (const component of current) {
      // Publishers stay available until in-flight handlers finish.
      if (component.type === 'pub-emitter') component.draining = true
      component.close()
    }
    shutdown = null
  })
  return shutdown
}

function register(component: Component) {
  if (shutdown) throw new Error('Cannot create a component during drain')
  components.add(component)
}

export default { register, components, drain, timeoutError }
export { register, components, drain, timeoutError }
