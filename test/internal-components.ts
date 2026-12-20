import test from 'ava'
import { Socket } from 'node:net'
import Component from '../src/components/component'
import Configurable from '../src/components/configurable'
import Monitorable, { type Monitoring } from '../src/components/monitorable'
import Discovery from '../src/components/discovery'
import matcher from '../src/components/messages'
import protocol from '../src/components/drain-protocol'
import options from '../src/options-builder'
import { axon } from '../src/transport'
import makePeer from './helpers/peer'

interface Service extends Monitoring {}

@Monitorable
@Configurable
class Service extends Component {
  declare static readonly environment: string
  declare static readonly useHostNames: boolean
  declare static setEnvironment: (environment?: string) => void
  declare static setUseHostNames: (useHostNames?: boolean) => void

  static label = 'custom'
  getKey() {
    return this.advertisement.key
  }
}

test('decorators preserve static and instance members and guard late lifecycle calls', t => {
  const ad = { name: 'custom', key: 'a' }
  const service = new Service(ad)
  t.is(Service.label, 'custom')
  Service.setUseHostNames(true)
  t.true(Service.useHostNames)
  Service.setUseHostNames()
  t.false(Service.useHostNames)
  t.is(service.advertisement, ad)
  t.is(service.getKey(), '$$a')
  service.onMonitorAdded(makePeer('no-port'))
  service.onMonitorInterval()
  t.is(service.monitorStatusPublisher, undefined)
  service.close()
  service.startDiscovery()
  t.false('discovery' in service)
})

test('matcher accepts immutable lists and distinguishes legacy and empty advertisements', t => {
  const names = ['a::**::z', 'b::*', 'ping'] as const
  const match = matcher(names)!
  t.true(match('a::b::c::z'))
  t.true(match('ping'))
  t.false(match('b::c::d'))
  t.false(matcher([])!('ping'))
  t.is(matcher(), null)
})

test('invalid drain frames cannot mark a peer or trigger an acknowledgement', t => {
  const sock = new axon.types.req()
  const peer = new Socket()
  protocol.listen(sock)
  const receive = sock.onmessage(peer)
  receive(sock.pack([42]))
  receive(sock.pack([42, 'token', 'cote:drain:v1']))
  receive(sock.pack(['drain', 42, 'cote:drain:v1']))
  t.false('drainId' in peer)
  t.is(peer.bytesWritten, 0)
  peer.destroy()
  sock.close()
})

test('environment parsers preserve explicit overrides, Docker fallback and Redis values', t => {
  const env = {
    COTE_ENV: 'prod',
    COTE_BROADCAST_ADDRESS: '10.0.0.255',
    DOCKERCLOUD_IP_ADDRESS: 'abc',
    COTE_CHECK_INTERVAL: '3000',
    COTE_HELLO_INTERVAL: '1200',
    COTE_NODE_TIMEOUT: '4200',
    COTE_LOG: 'FALSE',
    COTE_LOG_UNKNOWN_EVENTS: 'false',
    COTE_STATUS_LOGS_ENABLED: 'true',
    COTE_HELLO_LOGS_ENABLED: 'True',
    COTE_IGNORE_PROCESS: 'true',
    COTE_MULTICAST_ADDRESS: '224.0.0.1',
    COTE_DISCOVERY_REDIS_PORT: '6380',
    COTE_DISCOVERY_REDIS_DB: '2',
    COTE_DISCOVERY_REDIS_HOST: 'localhost',
  }
  t.deepEqual(options({}, env), {
    environment: 'prod',
    broadcast: '10.0.0.255',
    checkInterval: 3000,
    helloInterval: 1200,
    nodeTimeout: 4200,
    log: false,
    logUnknownEvents: false,
    statusLogsEnabled: true,
    helloLogsEnabled: true,
    ignoreProcess: true,
    multicast: '224.0.0.1',
    useHostNames: true,
    redis: { host: 'localhost', port: 6380, db: 2 },
  })
  t.is(options({}, { DOCKERCLOUD_IP_ADDRESS: 'abc' }).broadcast, '10.7.255.255')
  t.is(options({}, { COTE_USE_HOST_NAMES: 'false' }).useHostNames, true)
  t.is(options({}, { COTE_DISCOVERY_: '1' }).useHostNames, false)
  t.deepEqual(options({}, { COTE_DISCOVERY_REDIS: 'true' }).redis, {})
  const url = 'redis://localhost:6381'
  t.deepEqual(options({}, { COTE_DISCOVERY_REDIS_URL: url }).redis, { url })
  const explicit = options(
    { useHostNames: false, log: true, redis: { port: 1234 } },
    env
  )
  t.deepEqual(explicit.redis, { port: 1234 })
  t.false(explicit.useHostNames)
  t.true(explicit.log)
})

test('discovery exposes local elections, remote metadata and channel return values', async t => {
  const d = new Discovery(
    { name: 'local', key: 'test' },
    {
      log: false,
      port: 45000 + (process.pid % 10000),
      unicast: '127.0.0.1',
      helloInterval() {
        return this.settings.checkInterval / 2
      },
    }
  )
  t.teardown(() => {
    d.stop()
  })
  await new Promise<void>(resolve => d.once('helloEmitted', resolve))
  t.false(d.start())
  t.true(d.join('custom'))
  t.false(d.join('custom'))
  t.true(d.leave('custom'))
  t.false(d.send('hello', {}))
  d.once('promotion', local => t.true(local.isMaster))
  d.promote()
  d.demote(true)
  t.false(d.me.isMasterEligible)
  d.once('added', (node, packet, remote) => {
    t.is(node.hostName, packet.hostName)
    t.is(node.port, remote.port)
    t.true(node.lastSeen > 0)
  })
  d.evaluateHello(
    { ...d.me },
    { event: 'hello', iid: 'remote', pid: 'other', hostName: 'test' },
    { address: '127.0.0.1', port: 12345 }
  )
  t.is(d.nodes.remote.id, 'remote')
  t.plan(11)
})

// Compiled by pretest, never executed.
export function checkInternalTypes(d: Discovery) {
  // @ts-expect-error a component needs a name
  new Service({})
  // @ts-expect-error host selection is a boolean
  Service.setUseHostNames('true')
  // @ts-expect-error a peer is not a string
  d.on('added', (id: string) => id)
  // @ts-expect-error removal requires a peer
  d.emit('removed', 'id')
  // @ts-expect-error local nodes do not have a remote hostname
  d.me.hostName
  // @ts-expect-error demotion requires a boolean flag
  d.demote('permanent')
  // @ts-expect-error invalid status label
  d.statusLogger(d.me, 'other')
  // @ts-expect-error invalid advertisement
  matcher([42])
  // @ts-expect-error subscriber cannot receive requester acknowledgements
  protocol.listen(new axon.SubEmitterSocket())
  // @ts-expect-error environment integers are strings only before parsing
  options({ checkInterval: '10' })
}

test('legacy deep imports can still compose components without modifying the base', t => {
  const Configured = Configurable(Component)
  const Monitored = Monitorable(Configured)
  const service = new Monitored({ name: 'legacy' })
  t.teardown(() => service.close())
  t.false(Object.hasOwn(Component, 'setEnvironment'))
  t.false(Object.hasOwn(Configured.prototype, 'onMonitorAdded'))
  t.is(Monitored.environment, Service.environment)
  service.onMonitorInterval()
  t.true(service instanceof Component)
})
