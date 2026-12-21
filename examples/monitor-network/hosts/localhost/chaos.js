// Take down only one replica at a time. Require proof of routing before the next fault.
const { randomInt } = require('node:crypto')
module.exports = (children, start, dashboard) => {
  const workers = ['Warehouse A', 'Warehouse B']
  const totals = {
    completed: 0,
    failed: 0,
    mismatch: 0,
    dropped: 0,
    retry: 0,
    cycles: 0,
  }
  const ready = new Set()
  let offline,
    recovering,
    served = 0,
    timer,
    watchdog
  let incident, lastRecovery
  const snapshot = () => ({ ...totals, incident, served, lastRecovery })
  dashboard.on('connection', socket => socket.emit('chaos', snapshot()))
  setInterval(() => dashboard.emit('chaos', snapshot()), 1000).unref()
  function fail(reason) {
    console.error(reason, totals)
    process.exit(1)
  }
  function interrupt() {
    offline = workers[randomInt(workers.length)]
    served = 0
    const child = children.get(offline)
    ready.delete(offline)
    children.delete(offline)
    child.once('exit', () => {
      incident = {
        worker: offline,
        pid: child.pid,
        time: Date.now(),
        phase: 'Offline',
      }
      console.log('Offline', offline, child.pid)
      setTimeout(
        () => {
          if (!served) fail('No checkout completed on the surviving replica')
          recovering = offline
          offline = null
          incident.phase = 'Restarting'
          start('warehouse', recovering)
          watchdog = setTimeout(
            () => fail('Replacement never served a request'),
            15000
          )
        },
        randomInt(6500, 9500)
      )
    })
    child.kill('SIGKILL')
  }
  watchdog = setTimeout(() => fail('Initial routing check timed out'), 20000)
  return event => {
    if (event.kind === 'picked') {
      // Ignore replies already in transit when a worker exited.
      if (children.get(event.worker)?.pid !== event.pid) return
      ready.add(event.worker)
      if (event.worker === recovering) {
        clearTimeout(watchdog)
        totals.cycles++
        lastRecovery = {
          worker: recovering,
          pid: incident.pid,
          replacement: event.pid,
          served,
          elapsed: Date.now() - incident.time,
        }
        incident = null
        console.log('Recovered', recovering, event.pid, { served, ...totals })
        recovering = null
        timer = null
      }
      if (!timer && ready.size === workers.length) {
        clearTimeout(watchdog)
        timer = setTimeout(interrupt, randomInt(8000, 13000))
      }
      return
    }
    if (!Object.hasOwn(totals, event.kind)) return
    totals[event.kind]++
    if (event.kind === 'mismatch')
      fail('Wrong response for order ' + event.order)
    if (event.kind === 'failed') console.error('Checkout failed', event.order)
    if (
      event.kind === 'completed' &&
      incident &&
      offline &&
      event.worker !== offline
    )
      served++
  }
}
