export type Strategy = 'demand' | 'fixed' | 'adaptive'
export type RequestKind = 'demand' | 'save' | 'prefetch'
export type Direction = -1 | 0 | 1
export type AccessMode = 'idle' | 'cold' | 'random' | 'sequential' | 'reversal'
export type DecisionReason = 'no-access' | 'first-access' | 'non-adjacent' |
  'reacquiring' | 'direction-change' | 'latency-bound' | 'adjacent'

export interface Prediction {
  mode: AccessMode
  direction: Direction
  /** Confidence score from zero to one. */
  confidence: number
  /** Signed positions relative to the current index. */
  offsets: number[]
  reason: DecisionReason
}

export interface PolicyOptions {
  /** Adaptive depth limit, an integer from 0 to 8. Zero disables speculation. */
  maxLookahead?: number
}

export class AccessPolicy {
  constructor(options?: PolicyOptions)
  reset(): void
  sample(durations: {loadMs?: number; dwellMs?: number}): void
  observe(index: number): Prediction
  snapshot(): Prediction
}

export interface Admission<Key> {
  stored: boolean
  evicted: Key[]
}

/** Capacity counts caller-supplied payload sizes. Each size must be a positive safe integer. */
export class ByteCache<Key = unknown, Value = unknown> {
  constructor(capacityBytes: number)
  readonly capacityBytes: number
  readonly usedBytes: number
  readonly size: number
  /** Most recently used key first. */
  keys(): Key[]
  has(key: Key): boolean
  /** Look up without changing recency. */
  peek(key: Key): Value | undefined
  get(key: Key): Value | undefined
  put(key: Key, value: Value, bytes: number, protect?: Iterable<Key>, evictFirst?: Iterable<Key>): Admission<Key>
  delete(key: Key): boolean
  clear(): void
}

type PoolEventDetails =
  | {type: 'queued' | 'start' | 'complete'}
  | {type: 'join' | 'detach'; requestKind: RequestKind}
  | {type: 'promote' | 'demote'; previousKind: RequestKind}
  | {type: 'abort' | 'error'; reason: unknown}

export type PoolEvent = PoolEventDetails & {
  key: string
  id: number
  kind: RequestKind
  initialKind: RequestKind
  subscribers: number
}

export interface PoolLimits {
  concurrency?: number
  /** Maximum simultaneous speculative loads. Zero rejects new prefetch requests. */
  speculativeLimit?: number
}

export interface PoolOptions extends PoolLimits {
  onEvent?: (event: PoolEvent) => void
}

export interface SignalOptions {
  signal?: AbortSignal | null | undefined
}

export interface RequestOptions extends SignalOptions {
  kind?: RequestKind
}

export interface PoolStats {
  running: number
  queued: number
  subscribers: number
  runningPrefetch: number
  aborting: number
  closed: boolean
  started: number
  completed: number
  failed: number
  cancelled: number
  cancelledQueued: number
  cancelledRunning: number
  cancelledSubscribers: number
  joined: number
  promoted: number
  peakRunning: number
  peakQueued: number
}

/**
 * One loader per live key. All requests sharing a key must agree on the result type.
 * Supply a pool-wide value type to enforce it across callers.
 */
export class RequestPool<Value = unknown> {
  constructor(options?: PoolOptions)
  request<Result extends Value>(
    key: string,
    loader: (signal: AbortSignal) => Result | PromiseLike<Result>,
    options?: RequestOptions
  ): Promise<Awaited<unknown extends Value ? Result : Value>>
  has(key: string): boolean
  stats(): PoolStats
  idle(): Promise<void>
  close(reason?: unknown): void
}

type Measurable = string | ArrayBuffer | ArrayBufferView
type SizeOf<Value> = (value: Awaited<Value>, index: number) => number

interface LoaderOptions<Value> extends PoolLimits, PolicyOptions {
  length: number
  load: (index: number, signal: AbortSignal) => Value | PromiseLike<Value>
  capacityBytes?: number
  strategy?: Strategy
  /** Monotonic milliseconds. Defaults to performance.now(). */
  now?: () => number
}

/**
 * Strings use UTF-8 byte length. For custom payloads place load before sizeOf
 * for contextual inference, or provide the payload type explicitly.
 */
export type CacheFlowOptions<Value> =
  | (LoaderOptions<Value> & {sizeOf: SizeOf<Value>})
  | (LoaderOptions<Value & Measurable> & {sizeOf?: never})

export interface CacheFlowStats {
  requests: number
  hits: number
  joined: number
  misses: number
  hitRate: number
  loads: number
  aborted: number
  failed: number
  transferredBytes: number
  capacityBytes: number
  usedBytes: number
  peakBytes: number
  prefetched: number
  prefetchedBytes: number
  useful: number
  usefulBytes: number
  wasted: number
  wastedBytes: number
  evictions: number
  bypassed: number
  pool: PoolStats
}

export interface CacheSnapshot {
  mode: AccessMode | 'demand' | 'fixed'
  reason: DecisionReason | 'local-reuse' | 'demand' | 'fixed' |
    'known-reversal' | 'resumed-run' | 'known-successor' | 'in-flight-handoff'
  direction: Direction
  confidence: number
  offsets: number[]
  position: number | undefined
  cache: number[]
  pending: number[]
  prefetch: number[]
  usedBytes: number
  closed: boolean
}

/** Use a new instance when the source, version or identity of the stream changes. */
export class CacheFlow<Value> {
  constructor(options: CacheFlowOptions<Value>)
  read(index: number, options?: SignalOptions): Promise<Awaited<Value>>
  /** Fetch without moving the reading cursor. The caller owns persistence. */
  save(index: number, options?: SignalOptions): Promise<Awaited<Value>>
  stats(): CacheFlowStats
  snapshot(): CacheSnapshot
  idle(): Promise<void>
  close(): void
}
