import test from 'ava'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// Test the actual process failure without replacing AVA's exception handlers.
test('Redis discovery surfaces a refused connection', async t => {
  const script = `
    import cote from './dist/src/index.js'
    const { Requester, Responder } = cote({ log: false })
    new Requester({ name: 'redis requester' })
    new Responder({ name: 'redis responder' })
  `
  const error = await t.throwsAsync<Error & { code: number; stderr: string }>(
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
