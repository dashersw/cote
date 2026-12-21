// @ts-check
process.env.DISCOVERY_HOSTNAME = 'checkout.internal'
const cote = require('cote')
const assert = require('node:assert/strict')
cote({ log: false, port: 41000 + (process.pid % 10000) })
assert.equal('publisher' in cote, false)
assert.equal(require('cote/src'), cote)
assert.equal(require('cote/src/index.js'), cote)
assert.equal(require('cote/src/components/requester'), cote.Requester)
assert.equal(require('cote/src/components/responder.js'), cote.Responder)
const caller = new cote.Requester({ name: 'caller', timeout: 5000 })
assert.equal(caller.discovery.broadcast.hostName, 'checkout.internal')
const service = new cote.Responder({ name: 'service' })
service.on('echo', (message, reply) => reply(null, message.text))
caller
  .send({ type: 'echo', text: 'hello' })
  .then(value => assert.equal(value, 'hello'))
  .finally(() => cote.drain())

for (const name of ['contracts', 'transport'])
  assert.equal(require('cote/src/' + name), require('cote/src/' + name + '.js'))

for (const [name, method] of [
  ['error-protocol', 'decode'],
  ['framing', 'pack'],
  ['instance', 'verify'],
]) {
  const helper = require('cote/src/components/' + name)
  assert.equal(typeof helper[method], 'function')
  assert.equal(helper, require('cote/src/components/' + name + '.js'))
}
