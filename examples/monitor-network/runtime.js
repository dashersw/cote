const cote = require('../..')
const chaos = process.argv.includes('--chaos')
const port = Number(process.env.PORT || (chaos ? 5596 : 5592))
const name = process.env.COTE_DEMO_ROLE
const payloads = process.argv.includes('--payloads')
cote({
  environment: 'traffic-demo-' + port,
  port: 41000 + (port % 10000),
  helloInterval: 500,
  statusInterval: 1000,
  monitorPayloads: payloads,
  log: false,
})

if (name) process.once('disconnect', () => process.exit())
const scope = (namespace, key = 'orders') => ({
  name,
  namespace,
  key,
  timeout: 5000,
})
module.exports = { cote, port, name, payloads, scope, chaos }
