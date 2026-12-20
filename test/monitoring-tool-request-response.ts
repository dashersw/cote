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
  statusInterval: 300,
})

LogSuppress.init(console)

test.cb('Discover req&res', t => {
  t.plan(4)

  const key = r.generate()

  const requester = new Requester({
    name: `${t.title}: monitor requester`,
    key,
  })
  const responder = new Responder({
    name: `${t.title}: monitor responder`,
    key,
  })

  const monitoringTool = new MonitoringTool()
  const monitoringTool2 = new MonitoringTool()

  let counter = 0

  monitoringTool.monitor.on('status', status => {
    counter++

    t.is(status.id, requester.discovery.me.id)
    t.is(status.nodes[0], responder.discovery!.me.id)

    if (counter == 1) return

    monitoringTool.monitor.close()
    monitoringTool2.monitor.close()

    const original = requester.onMonitorInterval.bind(requester)
    requester.onMonitorInterval = () => {
      original()
      t.end()
    }
  })
})

function serverUrl(server: import('http').Server) {
  const { address, port } = server.address() as import('net').AddressInfo
  const host = address === '::' ? '[::1]' : '127.0.0.1'
  return `http://${host}:${port}`
}

test.serial('Render index.html', async t => {
  const { server } = new MonitoringTool()
  await once(server, 'listening')
  const response = await fetch(serverUrl(server))
  t.is(response.status, 200)
  t.is(
    await response.text(),
    fs.readFileSync('./src/monitoring-tool/frontend/index.html', 'utf8')
  )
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
      const nodes = ['first', 'second']
      discovery.nodes.remote = makePeer('remote')
      monitor.emit('status', { id: 'remote', nodes })
      discovery.emit('removed', makePeer('unrelated'))
      t.deepEqual(nodes, ['first', 'second'])
      discovery.emit('removed', makePeer('first'))
      t.deepEqual(nodes, ['second'])
      discovery.emit('removed', makePeer('second'))
      t.deepEqual(nodes, [])
      delete discovery.nodes.remote
      monitor.close()
      t.end()
    })
  }
)
