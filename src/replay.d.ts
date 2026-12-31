import type { CacheSnapshot, PolicyOptions, Strategy } from './index.js'

export interface ReplayInput extends PolicyOptions {
  /** 1 to 10,000 zero-based positions in the stream. */
  trace: readonly number[]
  /** Total stream length, not trace length. */
  length: number
  capacityKiB?: number
  latencyMs?: number
  dwellMs?: number
  /** Optional fixed size. Without it, simulated item size depends on position. */
  sizeKiB?: number
}

export interface ReplayOptions extends ReplayInput {
  strategy?: Strategy
}

export interface ReplayStep extends Pick<CacheSnapshot,
  'mode' | 'direction' | 'confidence' | 'reason' | 'pending' | 'prefetch'> {
  index: number
  position: number
  status: 'hit' | 'joined' | 'miss'
  waitMs: number
  startMs: number
  readyMs: number
  endMs: number
  /** Up to 128 keys in most-recent-first order. */
  cache: number[]
  /** Full resident count before truncation. */
  cacheCount: number
  usedKiB: number
}

export interface ReplayStats {
  requests: number
  hits: number
  joined: number
  misses: number
  hitRate: number
  totalWaitMs: number
  avgWaitMs: number
  p95WaitMs: number
  elapsedMs: number
  loads: number
  aborted: number
  transferredKiB: number
  prefetched: number
  useful: number
  wasted: number
  wastedKiB: number
  evictions: number
  peakKiB: number
}

export interface ReplayResult<Id extends Strategy = Strategy> {
  id: Id
  name: string
  steps: ReplayStep[]
  stats: ReplayStats
}

export function replay<Id extends Strategy>(
  options: ReplayInput & {strategy: Id}
): Promise<ReplayResult<Id>>
export function replay(options: ReplayInput & {strategy?: undefined}): Promise<ReplayResult<'adaptive'>>
export function replay(options: ReplayOptions): Promise<ReplayResult>

/** All three strategies run independently against the same input. */
export function compare(options: ReplayInput): Promise<[
  ReplayResult<'demand'>, ReplayResult<'fixed'>, ReplayResult<'adaptive'>
]>

export interface LoadBreakpoint {
  loads: number
  waitMs: number
  strategies: Strategy[]
}

/** Input runs must share the same trace and settings. For a load cap, take
 * the last point with loads <= cap. Identical outcomes share a point. */
export function loadFrontier(runs: readonly {
  id: Strategy
  stats: Pick<ReplayStats,'loads' | 'totalWaitMs'>
}[]): LoadBreakpoint[]
