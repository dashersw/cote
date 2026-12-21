import options from '../src/options-builder'
import createCote from '../src'
import test from './helpers/test'
import LogSuppress from '../lib/log-suppress'
import r from 'randomstring'
import process from 'process'

const environment = r.generate()

LogSuppress.init(console)

process.env.COTE_CHECK_INTERVAL = '5000'
process.env.COTE_IGNORE_PROCESS = 'true'

process.env.COTE_SEND_ERROR_STACK = 'true'
const { Requester, Responder } = createCote({ environment })

test('Incorporates environment variables', t => {
  const requester = new Requester({ name: 'requester' })

  t.true(requester.discovery.settings.checkInterval == 5000)
  t.true(requester.discovery.settings.ignoreProcess == true)
})

test('remote stacks require an explicit true value', t => {
  for (const value of [undefined, 'false', '0', '1', 'yes', '']) {
    t.not(options({}, { COTE_SEND_ERROR_STACK: value }).sendErrorStack, true)
  }
  t.true(options({}, { COTE_SEND_ERROR_STACK: 'TRUE' }).sendErrorStack)
  t.false(
    options({ sendErrorStack: false }, { COTE_SEND_ERROR_STACK: 'true' })
      .sendErrorStack
  )
})

test('the responder honors the stack environment setting and a per-service opt-out', async t => {
  for (const enabled of [true, false]) {
    const key = r.generate()
    const responder = new Responder(
      { name: 'worker', key },
      enabled
        ? { ignoreProcess: false }
        : { ignoreProcess: false, sendErrorStack: false }
    )
    const requester = new Requester(
      { name: 'caller', key, timeout: 3000 },
      { ignoreProcess: false }
    )
    responder.on('fail', async () => {
      const error = new Error('declined')
      error.stack = 'remote-only stack'
      throw error
    })
    const error = await t.throwsAsync(requester.send({ type: 'fail' }), {
      message: 'declined',
    })
    t.is(error.stack === 'remote-only stack', enabled)
  }
})
