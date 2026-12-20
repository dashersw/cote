import type { RedisOptions } from 'ioredis'
import type Requester from './components/requester'
import type Subscriber from './components/subscriber'

export interface DiscoveryOptions {
  environment?: string
  useHostNames?: boolean
  port?: number
  address?: string
  broadcast?: string | null
  multicast?: string | null
  multicastTTL?: number
  unicast?: string | string[]
  key?: string
  reuseAddr?: boolean
  ignore?: boolean
  ignoreInstance?: boolean
  mastersRequired?: number
  weight?: number
  client?: boolean
  server?: boolean
  helloInterval?:
    number | ((this: import('./transport').DiscoveryTransport) => number)
  checkInterval?: number
  nodeTimeout?: number
  masterTimeout?: number
  monitor?: boolean
  log?: boolean
  logUnknownEvents?: boolean
  helloLogsEnabled?: boolean
  statusLogsEnabled?: boolean
  ignoreProcess?: boolean
  disableScreen?: boolean
  interval?: number
  statusInterval?: number
  redis?: RedisOptions & { url?: string }
}

export interface Advertisement {
  name: string
  key?: string
  namespace?: string
  port?: number
  type?: string
  axon_type?: string
  subset?: string
  timeout?: number
  /** Advertise registered handlers and route by message type. */
  routeByType?: boolean
  lazy?: boolean
  messages?: string[]
  requests?: string[]
  respondsTo?: string[]
  broadcasts?: string[]
  subscribesTo?: string[]
}
export type ActorOptions = Omit<Partial<Advertisement>, 'routeByType'>
export interface LocalNode {
  isMaster: boolean
  isMasterEligible: boolean
  weight: number
  id: string
  address: string
  processId: string
  processCommand: string
  advertisement: Advertisement & { type: string }
}
export interface BridgeSocket {
  removeListener(event: string, listener: Callback): unknown
  on(event: string, listener: Callback): unknown
}
export interface PeerNode extends LocalNode {
  lastSeen: number
  port: number
  hostName: string
  advertisement: Advertisement & { key: string; type: string }
  namespace?: string
  requester?: Requester
  subscriber?: Subscriber
  requesterSocketHandler?: (socket: BridgeSocket) => void
}
export interface Message {
  type: string
  __timeout?: number
  __subset?: string
  [field: string]: any
}
export type Callback = (...args: any[]) => void
export type Handler = (request: Message, reply: Callback) => unknown
export interface DrainOptions {
  timeout?: number
}
