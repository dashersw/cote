import type { Message } from './components/messages'
import type { ActorOptions } from './components/actor'
import type { DiscoveryOptions, PeerNode } from './components/discovery'
import type { DrainOptions } from './drain'
import type { Listener, OnOptions } from 'eventemitter2'
import type ActorImpl from './components/actor'
import type RequesterImpl from './components/requester'
import type ResponderImpl from './components/responder'
import type PublisherImpl from './components/publisher'
import type SubscriberImpl from './components/subscriber'
import type Sockend from './components/sockend'
import type Monitor from './components/monitor'
import type MonitoringTool from './monitoring-tool'
import type TimeBalanced from './components/time-balanced-requester'
import type PendingBalanced from './components/pending-balanced-requester'

/** Each operation takes zero arguments or one object and describes its result. */
export type Contract<C> = {
  [K in keyof C]: C[K] extends (...args: infer A) => unknown
    ? A extends [data?: object]
      ? C[K]
      : never
    : never
}
type Key<C> = keyof C & string
type Input<F> = F extends (...args: infer A) => unknown ? A : never
type Payload<C extends Contract<C>, K extends Key<C>> = (Input<C[K]> extends []
  ? {}
  : NonNullable<Input<C[K]>[0]>) &
  Pick<Message, '__timeout' | '__subset'>
type Result<C extends Contract<C>, K extends Key<C>> = C[K] extends (
  ...args: never[]
) => infer R
  ? Awaited<R>
  : never
type Request<C extends Contract<C>, K extends Key<C>> = {
  [P in K]: Payload<C, P> & { type: P }
}[K]
type Incoming<C extends Contract<C>, K extends Key<C>> = {
  [P in K]: [] extends Input<C[P]>
    ? Partial<Payload<C, P>> & { type: P }
    : Request<C, P>
}[K]
type Timing = { averageTime: number }
// TimeBalancedRequester appends timing to the reply frames. For an
// error-only remote reply it occupies slot two. Local timeouts omit it.
type Failure<R> = R extends TimeBalanced ? Timing | undefined : undefined
type ErrorOnly<T = unknown> = (error: Parameters<Reply<T>>[0]) => void
type Reply<T, R = RequesterImpl, Extra extends unknown[] = []> = (
  ...args:
    | [error: null, result: T, ...Extra]
    | [error: Error, result: Failure<R>, ...Extra]
) => void
type Respond<T> = {
  (error: Error): void
  (error: null, result: T, onWrite?: (written: boolean) => void): void
}
type Handle<C extends Contract<C>, K extends Key<C>> = (
  request: Incoming<C, K>,
  reply: Respond<Result<C, K>>
) => Promise<Result<C, K>> | void
type Args<C extends Contract<C>, K extends Key<C>> =
  [] extends Input<C[K]> ? [data?: Payload<C, K>] : [data: Payload<C, K>]

type DispatchResult<R> = R extends TimeBalanced
  ? void
  : R extends PendingBalanced
    ? string | undefined
    : void

// TS checks the arity of a discriminated rest tuple exactly. Keep the
// shorter callback forms available when callers ignore trailing arguments.
export interface ObjectSend<C extends Contract<C>, R = RequesterImpl> {
  <K extends Key<C>>(request: Request<C, K>): Promise<Result<C, K>>
  <K extends Key<C>>(
    request: Request<C, K>,
    callback: Reply<
      Result<C, K>,
      R,
      R extends TimeBalanced ? [timing: Timing | undefined] : []
    >
  ): DispatchResult<R>
  <K extends Key<C>>(
    request: Request<C, K>,
    callback: Reply<Result<C, K>, R>
  ): DispatchResult<R>
  <K extends Key<C>>(
    request: Request<C, K>,
    callback: ErrorOnly
  ): DispatchResult<R>
}
interface Send<C extends Contract<C>> extends ObjectSend<C> {
  <K extends Key<C>>(
    type: K,
    ...args: Args<C, NoInfer<K>>
  ): Promise<Result<C, K>>
  <K extends Key<C>>(
    type: K,
    data: Payload<C, NoInfer<K>>,
    callback: Reply<Result<C, K>>
  ): void
  <K extends Key<C>>(
    type: K & ([] extends Input<C[K]> ? K : never),
    callback: Reply<Result<C, K>>
  ): void
  <K extends Key<C>>(
    type: K,
    data: Payload<C, NoInfer<K>>,
    callback: ErrorOnly
  ): void
  <K extends Key<C>>(
    type: K & ([] extends Input<C[K]> ? K : never),
    callback: ErrorOnly
  ): void
}

// With no contract, retain the dynamic API and allow explicit response types.
export interface DynamicSend {
  <T = any>(type: string | Message, callback: Reply<T>): void
  <T = any>(type: string, data: object, callback: Reply<T>): void
  <T = any>(type: string | Message, callback: ErrorOnly<T>): void
  <T = any>(type: string, data: object, callback: ErrorOnly<T>): void
  <T = any>(type: string, data?: object): Promise<T>
  <T = any>(request: Message): Promise<T>
}
interface DynamicRequests {
  /** Register a callback or async handler and advertise the request type. */
  on<D extends object = Message>(
    type: string,
    handler: (
      request: D & { type: string },
      reply: (...args: any[]) => void
    ) => unknown
  ): this
  /** Remove a previously registered handler by reference. */
  off<D extends object = Message>(
    type: string,
    handler: (
      request: D & { type: string },
      reply: (...args: any[]) => void
    ) => unknown
  ): this
  /** Send a request using a message name and payload or a request object. */
  send: DynamicSend
}
interface Requests<C extends Contract<C>> {
  on<K extends Key<C>>(type: K, handler: Handle<C, K>): this
  off<K extends Key<C>>(type: K, handler: Handle<C, K>): this
  send: Send<C>
}
interface DynamicEvents {
  publish<T = unknown>(topic: string, data?: T): void
  subscribe<T = any>(topic: string, handler: (data: T) => void): this
  unsubscribe<T = any>(topic: string, handler: (data: T) => void): this
}
interface Events<E> {
  publish<K extends Key<E>>(topic: K, ...args: EventArgs<E[K]>): void
  subscribe<K extends Key<E>>(
    topic: K,
    handler: (...args: EventArgs<E[K]>) => void
  ): this
  unsubscribe<K extends Key<E>>(
    topic: K,
    handler: (...args: EventArgs<E[K]>) => void
  ): this
}
export type Actor<C extends Contract<C> = never, E = never> = Omit<
  ActorImpl,
  | keyof DynamicEvents
  | 'publisher'
  | 'subscriber'
  | 'send'
  | 'on'
  | 'off'
  | 'requester'
  | 'responder'
> &
  ([E] extends [never] ? DynamicEvents : Events<E>) & {
    readonly publisher: Publisher<E>
    subscriber?: Subscriber<E>
    requester?: Requester<C>
    responder?: Responder<C>
  } & ([C] extends [never] ? DynamicRequests : Requests<C>)

export type Requester<
  C extends Contract<C> = never,
  R extends RequesterImpl = RequesterImpl,
> = [C] extends [never] ? R : Omit<R, 'send'> & { send: ObjectSend<C, R> }
type Lifecycle = 'cote:added' | 'cote:removed'
type WithLifecycle<E> = E & Record<Lifecycle, (node: PeerNode) => void>

// Keep the same event map when registering one-shot or limited listeners.
export interface Listeners<E> {
  on<K extends Key<E>>(type: K, handler: E[K]): void
  off<K extends Key<E>>(type: K, handler: E[K]): this
  removeListener<K extends Key<E>>(type: K, handler: E[K]): this
  removeAllListeners(type?: Key<E>): this
  once<K extends Key<E>>(
    type: K,
    handler: E[K],
    options?: true | OnOptions
  ): this | Listener
  many<K extends Key<E>>(
    type: K,
    count: number,
    handler: E[K],
    options?: boolean | OnOptions
  ): this | Listener
  prependMany: Listeners<E>['many']
  prependListener<K extends Key<E>>(
    type: K,
    handler: E[K],
    options?: boolean | OnOptions
  ): this | Listener
  prependOnceListener: Listeners<E>['prependListener']
  addListener: Listeners<E>['prependListener']
}
type WithListeners<T, E> = Omit<T, keyof Listeners<unknown>> &
  Listeners<WithLifecycle<E>>
export type Responder<C extends Contract<C> = never> = [C] extends [never]
  ? ResponderImpl
  : WithListeners<ResponderImpl, { [K in Key<C>]: Handle<C, K> }>
// Event signatures describe the single value sent over pub/sub. Direct
// payload maps remain usable for existing consumers.
type EventArgs<F> = F extends (...args: infer A) => unknown
  ? A extends [value?: unknown]
    ? A
    : never
  : [data: F]
export type Publisher<T = never> = [T] extends [never]
  ? PublisherImpl
  : Omit<PublisherImpl, 'publish'> & {
      publish<K extends Key<T>>(topic: K, ...args: EventArgs<T[K]>): void
    }
export type Subscriber<T = never> = [T] extends [never]
  ? SubscriberImpl
  : WithListeners<
      SubscriberImpl,
      { [K in Key<T>]: (...args: EventArgs<T[K]>) => void }
    >

type Statics<T> = Pick<T, keyof T>
type ClientConstructor<T extends typeof RequesterImpl> = Statics<T> & {
  new <C extends Contract<C> = never>(
    ...args: ConstructorParameters<T>
  ): Requester<C, InstanceType<T>>
}
export interface Cote extends DynamicRequests, DynamicEvents {
  sockend: ActorImpl['sockend']
  (options?: DiscoveryOptions): Cote
  /** Create an independent actor. Connections open on demand. */
  create<C extends Contract<C> = never, E = never>(
    options?: ActorOptions,
    discoveryOptions?: DiscoveryOptions
  ): Actor<C, E>
  /** Stop accepting work, finish in-flight requests and close all components. */
  drain(options?: DrainOptions): Promise<void>
  Requester: ClientConstructor<typeof RequesterImpl>
  TimeBalancedRequester: ClientConstructor<typeof TimeBalanced>
  PendingBalancedRequester: ClientConstructor<typeof PendingBalanced>
  Responder: Statics<typeof ResponderImpl> & {
    new <C extends Contract<C> = never>(
      ...args: ConstructorParameters<typeof ResponderImpl>
    ): Responder<C>
  }
  Publisher: Statics<typeof PublisherImpl> & {
    new <T = never>(
      ...args: ConstructorParameters<typeof PublisherImpl>
    ): Publisher<T>
  }
  Subscriber: Statics<typeof SubscriberImpl> & {
    new <T = never>(
      ...args: ConstructorParameters<typeof SubscriberImpl>
    ): Subscriber<T>
  }
  Sockend: typeof Sockend
  Monitor: typeof Monitor
  MonitoringTool: typeof MonitoringTool & {
    new (
      ...args: Parameters<typeof MonitoringTool>
    ): ReturnType<typeof MonitoringTool>
  }
}
