const components = new Set()
let shutdown

function timeoutError() {
  return Object.assign(new Error('Drain timed out.'), {
    code: 'COTE_DRAIN_TIMEOUT',
  })
}

function drain({ timeout = 10000 } = {}) {
  if (shutdown) return shutdown
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 2147483647) {
    return Promise.reject(new RangeError('Invalid drain timeout'))
  }

  const current = [...components]
  const requesters = current.filter(c => c.type === 'req')
  const responders = current.filter(c => c.type === 'rep')
  let timer
  const deadline = new Promise((resolve, reject) => {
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
    for (const component of current) component.close()
    shutdown = null
  })
  return shutdown
}

function register(component) {
  if (shutdown) throw new Error('Cannot create a component during drain')
  components.add(component)
}

module.exports = { register, components, drain, timeoutError }
