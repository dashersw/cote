const test = require('ava').default
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

// Test the actual process failure without replacing AVA's exception handlers.
test('Redis discovery surfaces a refused connection', async t => {
  const script = `
    const { Requester, Responder } = require('./')({ log: false })
    new Requester({ name: 'redis requester' })
    new Responder({ name: 'redis responder' })
  `
  const error = await t.throwsAsync(
    promisify(execFile)(process.execPath, ['-e', script], {
      env: {
        ...process.env,
        COTE_DISCOVERY_REDIS_HOST: '127.0.0.1',
        COTE_DISCOVERY_REDIS_PORT: '1',
      },
      timeout: 10000,
    })
  )
  t.is(error.code, 1)
  t.regex(error.stderr, /connect ECONNREFUSED 127\.0\.0\.1:1\b/)
})
