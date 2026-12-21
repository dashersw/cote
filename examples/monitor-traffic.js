// node examples/monitor-traffic.js [round|pending|time|network] [--payloads]
const { fork } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const cote = require('..')
const [strategy = 'pending'] = process.argv
  .slice(2)
  .filter(arg => !arg.startsWith('--'))
const payloads = process.argv.includes('--payloads')
if (strategy === 'network') {
  require('./monitor-network/hosts/localhost')
  return
}
const port = Number(process.env.PORT || 5588)
const role = process.env.COTE_DEMO_ROLE
const Client = {
  round: cote.Requester,
  pending: cote.PendingBalancedRequester,
  time: cote.TimeBalancedRequester,
}[strategy]
if (!Client) throw Error('Choose round, pending, time or network')
cote({
  environment: 'traffic-demo-' + port,
  port: 41000 + (port % 10000),
  helloInterval: 500,
  statusInterval: 1000,
  monitorPayloads: payloads,
  log: false,
})
const options = { key: 'orders' }
if (!role) {
  const { server } = new cote.MonitoringTool(port, { payloads })
  server.on('listening', () =>
    console.log(strategy, 'http://localhost:' + server.address().port)
  )
  const workers = [
    'checkout',
    'receipts',
    'warehouse-1',
    'warehouse-2',
    'warehouse-3',
  ]
  const children = workers.map(name =>
    fork(__filename, process.argv.slice(2), {
      env: { ...process.env, COTE_DEMO_ROLE: name },
    })
  )
  const stop = () => {
    for (const child of children) child.kill()
    process.exit()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  process.on('exit', () => children.forEach(child => child.kill()))
} else {
  process.once('disconnect', () => process.exit())
  if (role === 'checkout') {
    const client = new Client({
      ...options,
      name: strategy + ' checkout',
      timeout: 3000,
    })
    const events = new cote.Publisher({ ...options, name: 'orders' })
    let order = 0
    setInterval(async () => {
      if (client.pending >= 24 || client.sock.socks.length === 0) return
      try {
        const result = await client.send({
          type: 'reserve',
          order: ++order,
          items: 1 + (order % 4),
        })
        events.publish('order.reserved', result)
      } catch (error) {
        console.error(error.message)
      }
    }, 80)
  } else if (role === 'receipts') {
    new cote.Subscriber({ ...options, name: role }).on(
      'order.reserved',
      () => {}
    )
  } else {
    const latency = {
      'warehouse-1': 110,
      'warehouse-2': 350,
      'warehouse-3': 760,
    }[role]
    const worker = new cote.Responder({ ...options, name: role })
    worker.on('reserve', async ({ order, items }) => {
      await delay(latency + Math.random() * 65)
      return { order, items, warehouse: role }
    })
  }
}
