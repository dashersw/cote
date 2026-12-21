const { fork } = require('node:child_process')
const path = require('node:path')
const { cote, port, payloads, chaos } = require('../../runtime')
const workers = {
  storefront: ['Storefront'],
  web: ['Web gateway'],
  checkout: ['Checkout'],
  inventory: ['Inventory'],
  payments: ['Payments'],
  warehouse: ['Warehouse A', 'Warehouse B'],
  bank: ['Bank'],
  ledger: ['Ledger'],
  receipts: ['Receipts'],
}
const { server, dashboard } = new cote.MonitoringTool(port, { payloads })
server.on('listening', () =>
  console.log('Monitor http://localhost:' + server.address().port)
)
const children = new Map()
const faults = chaos && require('./chaos')(children, start, dashboard)
function start(role, name) {
  const args = process.argv
    .slice(2)
    .filter(arg => ['--payloads', '--chaos'].includes(arg))
  const child = fork(path.join(__dirname, role, 'index.js'), args, {
    env: { ...process.env, COTE_DEMO_ROLE: name },
  })
  children.set(name, child)
  if (faults) child.on('message', faults)
  child.once('exit', () => {
    if (children.get(name) !== child) return
    children.delete(name)
    console.error(name, 'exited unexpectedly')
    process.exit(1)
  })
}
for (const [role, names] of Object.entries(workers))
  for (const name of names) start(role, name)
process.on('exit', () => children.forEach(child => child.kill()))
process.once('SIGINT', () => process.exit())
process.once('SIGTERM', () => process.exit())
