import { until } from './helpers/requests'
import makePeer from './helpers/peer'
import createCote from '../src'
import test from './helpers/test'
import LogSuppress from '../lib/log-suppress'
import r from 'randomstring'
import { once } from 'node:events'
import fs from 'fs'
import sinon from 'sinon'
import childProcess from 'child_process'

const environment = r.generate()
const { Requester, Responder, MonitoringTool } = createCote({
  environment,
  useHostNames: true,
  // Allow discovery retries within the deadline for two status reports.
  helloInterval: 100,
  statusInterval: 300,
})

LogSuppress.init(console)

test.serial('Discover req&res', async t => {
  t.plan(6)

  const key = r.generate()

  const requester = new Requester({
    name: `${t.title}: monitor requester`,
    key,
  })
  const responder = new Responder({
    name: `${t.title}: monitor responder`,
    key,
  })

  await until('peer identified', () => !!requester.sock.socks[0]?.id)
  const monitoringTool = new MonitoringTool()
  const monitoringTool2 = new MonitoringTool()

  const reports: Array<{ id: string; nodes: Array<string | null> }> = []
  monitoringTool.monitor.on('status', status => reports.push(status))
  // Port scans and binding precede discovery. Measure the reporting deadline
  // from readiness, with the listener already installed to catch early reports.
  await Promise.all(
    [monitoringTool, monitoringTool2].map(({ monitor }) =>
      once(monitor.sock.sock, 'bind', { signal: AbortSignal.timeout(10000) })
    )
  )
  await until('two status reports', () => reports.length >= 2)
  for (const status of reports.slice(0, 2)) {
    t.is(status.id, requester.discovery.me.id)
    t.is(status.nodes[0], responder.discovery!.me.id)
  }
  t.truthy(requester.monitorInterval)
  monitoringTool.monitor.close()
  monitoringTool2.monitor.close()
  await until(
    'monitor disconnects',
    () => requester.monitorStatusPublisher!.sock.socks.length === 0
  )
  t.is(requester.monitorInterval, undefined)
  requester.onMonitorInterval()
  requester.close()
  responder.close()
})

function serverUrl(server: import('http').Server) {
  const { address, port } = server.address() as import('net').AddressInfo
  const host = address === '::' ? '[::1]' : '127.0.0.1'
  return `http://${host}:${port}`
}

test.serial('Render index.html', async t => {
  const { server } = new MonitoringTool()
  await once(server, 'listening')
  const css = await fetch(serverUrl(server) + '/monitor.css')
  t.is(css.headers.get('content-type'), 'text/css')
  t.is(
    await css.text(),
    fs.readFileSync('./src/monitoring-tool/frontend/monitor.css', 'utf8')
  )
  const insights = await fetch(serverUrl(server) + '/insights.js')
  t.is(insights.headers.get('content-type'), 'text/javascript')
  t.is(
    await insights.text(),
    fs.readFileSync('./src/monitoring-tool/frontend/insights.js', 'utf8')
  )
  const logo = await fetch(serverUrl(server) + '/cote.png')
  t.is(logo.headers.get('content-type'), 'image/png')
  t.deepEqual(
    Buffer.from(await logo.arrayBuffer()),
    fs.readFileSync('./src/monitoring-tool/frontend/cote.png')
  )
  const html = fs.readFileSync(
    './src/monitoring-tool/frontend/index.html',
    'utf8'
  )
  for (const path of [
    '/',
    '/map/processes?group=example',
    '/map/components?component=example',
    '/discovery?component=example',
    '/traffic?match=ledger.posted&kind=received',
    '/services?q=web%20gateway',
    '/hosts?host=localhost&process=example',
  ]) {
    const response = await fetch(serverUrl(server) + path)
    t.is(response.status, 200, path)
    t.is(await response.text(), html, path)
  }
})

test.serial('Cannot render index.html', async t => {
  const { server } = new MonitoringTool()
  await once(server, 'listening')
  const stub = sinon
    .stub(fs, 'readFile')
    .callsFake((filename, cb) => cb(new Error('error!'), Buffer.alloc(0)))
  try {
    const response = await fetch(serverUrl(server))
    t.is(response.status, 500)
    t.is(await response.text(), 'Error loading index.html')
  } finally {
    stub.restore()
  }
})

test.serial.cb('Receive status from another process', t => {
  const monitoringTool = new MonitoringTool()

  monitoringTool.monitor.once('status', status => {
    p1.kill()
    p2.kill()
    t.truthy(status.id)
    t.end()
  })

  const p1 = childProcess.fork('./examples/requester.js', {
    env: { COTE_ENV: environment },
    silent: true,
  })
  const p2 = childProcess.fork('./examples/responder.js', {
    env: { COTE_ENV: environment },
    silent: true,
  })
})

test.serial.cb('Server throws unknown error', t => {
  t.plan(1)

  const originalListeners = process.listeners('uncaughtException')

  process.removeAllListeners('uncaughtException')

  process.on('uncaughtException', function (err) {
    if (err.message != 'unknown error') {
      originalListeners.forEach(l => l(err, 'uncaughtException'))

      throw err
    }

    t.pass()
    t.end()
  })

  const monitoringTool = new MonitoringTool()
  monitoringTool.server.on('listening', () =>
    monitoringTool.server.emit('error', new Error('unknown error'))
  )
})

test.serial.cb('Server throws EADDRINUSE error', t => {
  t.plan(1)

  const monitoringTool = new MonitoringTool()

  monitoringTool.server.once('listening', () => {
    monitoringTool.server.close(() => {
      monitoringTool.server.emit('error', { code: 'EADDRINUSE' })
      monitoringTool.server.once('listening', () => {
        t.pass()
        t.end()
      })
    })
  })
})

test.serial.cb('Monitoring tool ignores status updates from unknown ids', t => {
  const monitoringTool = new MonitoringTool()

  monitoringTool.monitor.sock.sock.on('bind', () =>
    monitoringTool.monitor.emit('status', { id: 0 })
  )

  t.pass()
  t.end()
})

test.serial.cb(
  'Removing a responder preserves unrelated monitoring links',
  t => {
    const { monitor } = new MonitoringTool()
    monitor.sock.sock.once('bind', () => {
      const discovery = monitor.discovery!
      const local = makePeer('local')
      local.processId = discovery.me.processId
      discovery.nodes.local = local
      const internal = ['first']
      monitor.emit('status', { id: 'local', nodes: internal })
      const nodes = ['first', 'second']
      discovery.nodes.remote = makePeer('remote')
      monitor.emit('status', { id: 'remote', nodes })
      discovery.emit('removed', makePeer('unrelated'))
      t.deepEqual(nodes, ['first', 'second'])
      discovery.emit('removed', makePeer('first'))
      t.deepEqual(nodes, ['second'])
      t.deepEqual(internal, ['first'])
      discovery.emit('removed', makePeer('second'))
      t.deepEqual(nodes, [])
      delete discovery.nodes.remote
      monitor.close()
      t.end()
    })
  }
)

test.serial(
  'graph keeps host zero, advertises roles and skips missing peers',
  async t => {
    const clock = sinon.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    })
    const publish = sinon.spy(createCote.Publisher.prototype, 'publish')
    const { monitor } = new MonitoringTool()
    try {
      await once(monitor.sock.sock, 'bind')
      const peer = makePeer('worker')
      peer.advertisement.axon_type = 'rep'
      peer.advertisement.actor = true
      peer.advertisement.namespace = 'stock'
      const types = {
        messages: ['reserve'],
        requests: ['order'],
        respondsTo: ['quote'],
        broadcasts: ['paid'],
        subscribesTo: ['done'],
      }
      Object.assign(peer.advertisement, types)
      peer.advertisement.key = 'prod:eu:$$orders$$priority'
      peer.advertisement.subset = 'west'
      monitor.discovery!.nodes.worker = peer
      monitor.emit('status', { id: 'worker', nodes: [null, 'gone'] })
      clock.tick(5000)
      const graph = publish.lastCall.args[1] as {
        nodes: {
          id: string
          role?: string
          actor?: boolean
          namespace?: string
          key?: string
        }[]
        links: { source: number; target: number }[]
      }
      t.is(graph.nodes[0].id, 'localhost')
      t.is(graph.nodes[2].role, 'rep')
      t.true(graph.nodes[2].actor)
      t.is(graph.nodes[2].namespace, 'stock')
      t.like(graph.nodes[2], {
        key: 'prod:eu:$$orders$$priority',
        environment: 'prod:eu',
        serviceKey: 'orders$$priority',
        subset: 'west',
      })
      t.like(graph.nodes[2], types)
      t.deepEqual(graph.links, [
        { source: 2, target: 1 },
        { source: 1, target: 0 },
      ])
    } finally {
      monitor.close()
      publish.restore()
      clock.restore()
    }
  }
)

test.serial(
  'release regression oversized graph keeps local dashboard live and feed recovers',
  async t => {
    const { publicationEncoder } = await import('../src/components/framing.js')
    const { components } = await import('../src/drain.js')
    const clock = sinon.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    })
    const { monitor, dashboard } = new MonitoringTool()
    const output = [...components]
      .reverse()
      .find(
        c =>
          c instanceof createCote.Publisher &&
          c.advertisement.name === 'status publisher'
      ) as createCote.Publisher
    const local = sinon.spy(dashboard, 'emit')
    try {
      await Promise.all([
        once(monitor.sock.sock, 'bind'),
        once(output.sock.sock, 'bind'),
      ])
      const encode = publicationEncoder(1024)
      const pack = sinon.spy(encode)
      output.sock.sock.pack = pack
      const worker = makePeer('large')
      worker.advertisement.messages = ['x'.repeat(1024)]
      monitor.discovery!.nodes.large = worker
      clock.tick(5000)
      t.true(pack.threw('RangeError'))
      delete monitor.discovery!.nodes.large
      clock.tick(5000)
      t.is(
        local.getCalls().filter(call => call.args[0] === 'statusUpdate').length,
        2
      )
      t.true(Buffer.isBuffer(pack.lastCall.returnValue))
      output.sock.sock.pack = () => {
        throw new RangeError('unrelated')
      }
      t.throws(() => clock.tick(5000), { message: 'unrelated' })
    } finally {
      clock.restore()
      monitor.close()
    }
  }
)
