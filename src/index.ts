import type { Cote } from './contracts'
import type * as Contracts from './contracts'
import type { ActorOptions, DiscoveryOptions, Handler } from './types'
import lifecycle from './drain'
import Actor from './components/actor'
import Discovery from './components/discovery'
import Requester from './components/requester'
import Responder from './components/responder'
import Publisher from './components/publisher'
import Subscriber from './components/subscriber'
import Sockend from './components/sockend'
import Monitor from './components/monitor'
import MonitoringTool from './monitoring-tool'
import TimeBalancedRequester from './components/time-balanced-requester'
import PendingBalancedRequester from './components/pending-balanced-requester'

import optionsBuilder from './options-builder'

const cote = (options: DiscoveryOptions = {}): Cote => {
  options = optionsBuilder(options)

  Discovery.setDefaults(options)

  const components = [
    Requester,
    Responder,
    Publisher,
    Subscriber,
    Sockend,
    TimeBalancedRequester,
    PendingBalancedRequester,
  ]

  components.forEach(function (component) {
    component.setEnvironment(options.environment)
    component.setUseHostNames && component.setUseHostNames(options.useHostNames)
  })

  return api
}

cote.drain = lifecycle.drain
cote.create = (options?: ActorOptions, discoveryOptions?: DiscoveryOptions) =>
  new Actor(options, discoveryOptions)

let instance: Actor | undefined
function defaultInstance() {
  if (!instance || instance.closed) instance = cote.create()
  return instance
}

cote.on = (type: string, handler: Handler): Cote => {
  defaultInstance().on(type, handler)
  return api
}
cote.off = (type: string, handler: Handler): Cote => {
  if (instance) instance.off(type, handler)
  return api
}
cote.publish = (topic: string, data?: unknown) =>
  defaultInstance().publish(topic, data)
cote.subscribe = (topic: string, handler: import('./types').Callback): Cote => {
  defaultInstance().subscribe(topic, handler)
  return api
}
cote.unsubscribe = (
  topic: string,
  handler: import('./types').Callback
): Cote => {
  instance?.unsubscribe(topic, handler)
  return api
}
cote.sockend = <S extends import('./components/sockend').AnyServer>(io: S) =>
  defaultInstance().sockend(io)
cote.send = (...args: Parameters<Actor['send']>) =>
  defaultInstance().send(...args)

cote.Requester = Requester
cote.Responder = Responder
cote.Publisher = Publisher
cote.Subscriber = Subscriber
cote.Sockend = Sockend
cote.Monitor = Monitor
cote.MonitoringTool = MonitoringTool as Cote['MonitoringTool']
cote.TimeBalancedRequester = TimeBalancedRequester
cote.PendingBalancedRequester = PendingBalancedRequester

// The same runtime functions handle both dynamic and contract-checked calls.
const api = Object.defineProperty(
  cote as typeof cote & { readonly publisher: Publisher },
  'publisher',
  { get: () => defaultInstance().publisher }
) as Cote
namespace api {
  export type Component = import('./components/component').default
  export type Actor<
    C extends Contracts.Contract<C> = never,
    E = never,
  > = Contracts.Actor<C, E>
  export type Requester<C extends Contracts.Contract<C> = never> =
    Contracts.Requester<C>
  export type Responder<C extends Contracts.Contract<C> = never> =
    Contracts.Responder<C>
  export type Publisher<T = never> = Contracts.Publisher<T>
  export type Subscriber<T = never> = Contracts.Subscriber<T>
  export type TimeBalancedRequester<C extends Contracts.Contract<C> = never> =
    Contracts.Requester<C, InstanceType<typeof TimeBalancedRequester>>
  export type PendingBalancedRequester<
    C extends Contracts.Contract<C> = never,
  > = Contracts.Requester<C, InstanceType<typeof PendingBalancedRequester>>
  export type Sockend<
    S extends import('./components/sockend').AnyServer =
      import('socket.io').Server,
  > = import('./components/sockend').default<S>
  export type Monitor = InstanceType<typeof Monitor>
  export type Advertisement = import('./types').Advertisement
  export type DiscoveryOptions = import('./types').DiscoveryOptions
  export type ActorOptions = import('./types').ActorOptions
  export type DrainOptions = import('./types').DrainOptions
  export type RequesterAdvertisement = Advertisement
  export type ResponderAdvertisement = Advertisement
  export type PublisherAdvertisement = Advertisement
  export type SubscriberAdvertisement = Advertisement
  export type SockendAdvertisement = Advertisement
  export type MonitorAdvertisement =
    import('./components/monitor').MonitorAdvertisement
  export type StatusAdvertisement = Advertisement
  export type Status = import('./types').PeerNode
  export type Event = Message
  export type Message = import('./types').Message
}
cote()
export default api
