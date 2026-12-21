import type { Advertisement, Callback } from './components/component'
import type {
  DiscoveryOptions,
  LocalNode,
  PeerNode,
} from './components/discovery'
import axonModule from '@dashersw/axon'
import discoveryModule from '@dashersw/node-discover'
// Axon and node-discover ship no declarations. Keep the wire boundary here.
import type { EventEmitter } from 'node:events'
import type { Socket, Server } from 'node:net'

export interface Sample {
  sent: number
  end?: number
}
export interface Route {
  node: PeerNode
  connecting?: boolean
  initialized?: boolean
  signature?: string
  matches?: ((type: string) => boolean) | null
}
export interface Peer extends Socket {
  verifyInstance?: (frame: Buffer) => void
  _host?: string
  id?: string
  uuid?: string
  subset?: string
  traceFrame?: boolean | 'compact' | 'batch'
  drainId?: string
  route?: Route
  matches?: Route['matches']
  missed?: Set<string>
  samples?: Sample[]
  average?: number
  count?: number
}
interface Connection {
  close(): void
  bind(port: number): void
  connect(port: number, address: string, connected?: (peer: Peer) => void): void
}
export interface Transport extends Connection, EventEmitter {
  handleErrors(peer: Peer): void
  addSocket(peer: Peer): void
  on(event: 'connect' | 'socket close', fn: (peer: Peer) => void): this
  on(event: 'bind', fn: () => void): this
  on(event: string | symbol, fn: Callback): this
  server: Server
  socks: Peer[]
  set(key: string, value: unknown): void
  pack(frames: unknown[]): Buffer
  onmessage(peer: Peer): (buffer: Buffer) => void
}
export interface RequestSocket extends Transport {
  identity: string
  n: number
  id(): string
  callbacks: Record<string, Callback & { sock: Peer }>
}
export interface PubSocket extends Connection {
  sock: Transport & { enqueue(frames: unknown[]): void }
  emit(topic: string, data: unknown): void
}
export interface SubSocket extends Connection {
  listeners: { event: string; fn: Callback; re: RegExp }[]
  off(topic: string): void
  onmessage(): (packet: Buffer) => void
  sock: Transport
  on(topic: string, fn: Callback): void
}
export type ComponentSocket = Transport | PubSocket | SubSocket
export const axon: {
  types: {
    req: new () => RequestSocket
    rep: new () => Transport
    'pub-emitter': new () => PubSocket
    'sub-emitter': new () => SubSocket
  }
  PubEmitterSocket: new () => PubSocket
  SubEmitterSocket: new () => SubSocket
  Socket: {
    prototype: {
      onmessage(this: {
        emit(event: string, ...args: unknown[]): void
      }): (buffer: Buffer) => void
    }
  }
} = axonModule

interface Packet {
  event: string
  pid: string
  iid: string
  hostName: string
  data?: unknown
}
interface Remote {
  address: string
  port: number
}
type Ready = (error: Error | null, started: boolean) => void
type Settings = Required<
  Pick<
    DiscoveryOptions,
    | 'helloInterval'
    | 'checkInterval'
    | 'nodeTimeout'
    | 'masterTimeout'
    | 'address'
    | 'port'
    | 'broadcast'
    | 'multicast'
    | 'mastersRequired'
    | 'weight'
    | 'client'
    | 'server'
    | 'ignoreProcess'
    | 'ignoreInstance'
  >
> & {
  reuseAddr?: boolean
  multicastTTL: number | null
  unicast: string | string[] | null
  key: string | null
  // The Redis adapter copies URL.port (a string) into its settings.
  redis:
    | (Omit<NonNullable<DiscoveryOptions['redis']>, 'port'> & {
        port?: number | string
      })
    | null
}
interface DiscoveryNetwork extends EventEmitter {
  instanceUuid: string
  processUuid: string
  hostName: string
  address: string
  port: number
  reuseAddr: boolean
  multicastTTL: number
  broadcast: string | null
  multicast: string | null
  unicast: string | string[] | null
  start(callback?: (error?: Error) => void): void
  stop(callback?: () => void): void
  send(event: string, data?: unknown): void
  encode(
    data: unknown,
    callback: (error: Error | null, encoded: string | null) => void
  ): void
  decode(
    data: Buffer | string,
    callback: (error: Error | null, decoded: unknown) => void
  ): void
}
interface DiscoveryEvents {
  added: [node: PeerNode, packet: Packet, remote: Remote]
  removed: [node: PeerNode]
  helloReceived: [node: PeerNode]
  master: [node: PeerNode, packet: Packet, remote: Remote]
  promotion: [node: LocalNode]
  demotion: [node: LocalNode]
  helloEmitted: []
  error: [error: Error]
}
export interface DiscoveryTransport extends EventEmitter<DiscoveryEvents> {
  me: LocalNode
  nodes: Record<string, PeerNode>
  settings: Settings
  broadcast: DiscoveryNetwork
  channels: Array<string | undefined>
  start(callback?: Ready): false | void
  stop(): false | void
  promote(): void
  demote(permanent?: boolean): void
  check(): void
  evaluateHello(data: LocalNode, packet: Packet, remote: Remote): void
  join(
    channel: string,
    listener?: (data: unknown, packet: Packet, remote: Remote) => void
  ): boolean
  leave(channel: string): boolean
  send(channel: string, data: unknown): boolean
  hello(): void
  advertise(advertisement: Advertisement): void
  eachNode(fn: (node: PeerNode) => void): void
}
export const Discover: {
  weight(): number
  new (options: DiscoveryOptions, ready?: Ready): DiscoveryTransport
} = discoveryModule

// Axon 2.0.5 only supplies the peer to connect's callback on success.
// Its synchronous handleErrors hook sees the exact socket before dialing.
export function connectPeer(
  socket: Transport | SubSocket,
  port: number,
  address: string,
  failed: () => void,
  connected: (peer: Peer) => void
) {
  const transport = 'sock' in socket ? socket.sock : socket
  const handle = transport.handleErrors
  transport.handleErrors = peer => {
    handle.call(transport, peer)
    peer.once('close', failed)
    peer.once('connect', () => peer.off('close', failed))
  }
  try {
    socket.connect(port, address, connected)
  } catch (error) {
    failed()
    throw error
  } finally {
    transport.handleErrors = handle
  }
}
