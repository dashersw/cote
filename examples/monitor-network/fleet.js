// Run six processes with ten components apiece on an isolated discovery port.
const { fork } = require('node:child_process')
const cote = require('../..')
const port = Number(process.env.PORT || 5594)
const worker = process.argv[2]
cote({
  environment: 'fleet-' + port,
  port: 41000 + (port % 10000),
  helloInterval: 1500,
  statusInterval: 1000,
  log: false,
})
if (!worker) {
  const { server } = new cote.MonitoringTool(port)
  server.on('listening', () =>
    console.log(
      'Fleet http://localhost:' + server.address().port + '/map/components'
    )
  )
  const children = Array.from({ length: 6 }, (_, i) =>
    fork(__filename, [String(i)])
  )
  process.on('exit', () => children.forEach(child => child.kill()))
  process.once('SIGINT', () => process.exit())
  process.once('SIGTERM', () => process.exit())
} else {
  process.once('disconnect', () => process.exit())
  for (let i = 0; i < 10; i++) {
    const namespace = 'region-' + Math.floor(Number(worker) / 2)
    const key = 'item-' + i
    const client = Number(worker) % 2 === 0
    const options = {
      namespace,
      key,
      name: (client ? 'Reader ' : 'Catalog ') + worker + ' · ' + i,
    }
    if (client) {
      const requester = new cote.Requester({ ...options, timeout: 3000 })
      setInterval(
        () => {
          if (requester.sock.socks.length)
            requester.send({ type: 'lookup', item: i }).catch(console.error)
        },
        1500 + i * 50
      )
    } else
      new cote.Responder(options).on('lookup', async ({ item }) => ({
        item,
        available: true,
      }))
  }
}
