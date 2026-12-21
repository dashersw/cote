import { once } from 'node:events'
import { until } from './helpers/requests'
import createCote from '../src'
import test from './helpers/test'
import LogSuppress from '../lib/log-suppress'
import r from 'randomstring'

const environment = r.generate()
const { Publisher, Subscriber, MonitoringTool } = createCote({
  environment,
  // Allow discovery retries within the deadline for two status reports.
  helloInterval: 100,
  statusInterval: 300,
})

LogSuppress.init(console)

test.serial('Monitoring tool pub&sub', async t => {
  t.plan(7)

  const key = r.generate()

  const publisher = new Publisher({
    name: `${t.title}: monitor publisher`,
    key,
  })
  const subscriber = new Subscriber({
    name: `${t.title}: monitor subscriber`,
    key,
  })

  await until('peer identified', () => !!subscriber.sock.sock.socks[0]?.id)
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
    t.is(status.id, subscriber.discovery.me.id)
    t.is(status.nodes[0], publisher.discovery!.me.id)
  }
  // Legacy sockets can lack the discovery id. Fall back to the address.
  const peer = subscriber.sock.sock.socks[0]
  delete peer.id
  subscriber.onMonitorInterval()
  t.is(subscriber.sock.sock.socks[0].id, publisher.discovery!.me.id)
  t.truthy(subscriber.monitorInterval)
  monitoringTool.monitor.close()
  monitoringTool2.monitor.close()
  await until(
    'monitor disconnects',
    () => subscriber.monitorStatusPublisher!.sock.socks.length === 0
  )
  t.is(subscriber.monitorInterval, undefined)
  subscriber.onMonitorInterval()
  subscriber.close()
  publisher.close()
})
