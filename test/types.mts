// Compile only. Package self-references exercise both public export paths.
import {
  CacheFlow, AccessPolicy, ByteCache, RequestPool,
  type CacheFlowOptions, type CacheFlowStats, type RequestKind, type PoolEvent
} from 'cacheflow-read-ahead'
import { compare, replay, loadFrontier, type ReplayInput, type ReplayResult } from 'cacheflow-read-ahead/replay'

declare function expect<T>(value: T): void
const controller = new AbortController()

const flow = new CacheFlow({
  length: 40,
  async load(index, signal) {
    signal.throwIfAborted()
    return 'chapter ' + index.toFixed()
  }
})
expect<Promise<string>>(flow.read(0, {signal: controller.signal}))
expect<string>(await flow.save(1))
expect<CacheFlowStats>(flow.stats())
expect<number>(flow.stats().pool.cancelledRunning + flow.stats().pool.cancelledQueued)
expect<number | undefined>(flow.snapshot().position)
expect<Promise<Uint8Array>>(new CacheFlow({length:1, load: () => new Uint8Array(4)}).read(0))
const binary: CacheFlowOptions<Uint8Array> = {length:1, load:async i => new Uint8Array(i)}
expect<Uint8Array>(await new CacheFlow(binary).read(0))
const strings: CacheFlowOptions<string> = {length:1, load:i => String(i)}
expect<string>(await new CacheFlow(strings).save(0))

const measured = new CacheFlow({
  length: 2,
  load: async index => ({index, bytes: 128}),
  sizeOf: (item, index) => item.bytes + index
})
expect<{index:number; bytes:number}>(await measured.read(0))
const numeric: CacheFlowOptions<number> = {length:1, load: n => n, sizeOf: () => 8}
expect<number>(await new CacheFlow(numeric).save(0))
await measured.idle()
measured.close()

const cache = new ByteCache<number, string>(128)
expect<number[]>(cache.put(3, 'three', 5, new Set([2])).evicted)
expect<string | undefined>(cache.peek(9))
expect<boolean>(cache.delete(9))

const policy = new AccessPolicy({maxLookahead:2})
policy.sample({loadMs:10, dwellMs:12})
expect<-1 | 0 | 1>(policy.observe(0).direction)
expect<number[]>(policy.snapshot().offsets)
policy.reset()

const pool = new RequestPool({onEvent(event) {
  expect<PoolEvent>(event)
  if (event.type === 'abort') expect<unknown>(event.reason)
  if (event.type === 'promote') expect<RequestKind>(event.previousKind)
  if (event.type === 'detach') expect<RequestKind>(event.requestKind)
  // @ts-expect-error Only join and detach events have requestKind.
  if (event.type === 'complete') expect<RequestKind>(event.requestKind)
}})
expect<boolean>(pool.has('test'))
expect<number>(await pool.request('test', async signal => signal.aborted ? 0 : 1, {kind:'save'}))
const textPool = new RequestPool<string>()
expect<Promise<string>>(textPool.request('key', () => 'text', {kind:'prefetch'}))
pool.close(new Error('end'))

const input = {trace:[0, 3, 1, 2], length:4} as const satisfies ReplayInput
const [demand, fixed, adaptive] = await compare(input)
expect<'demand'>(demand.id)
expect<'fixed'>(fixed.id)
expect<'adaptive'>(adaptive.id)
expect<number | undefined>(loadFrontier([fixed,adaptive]).at(0)?.waitMs)
// @ts-expect-error Budget comparison needs both cost and delay.
loadFrontier([{id:'fixed', stats:{loads:12}}])
expect<number | undefined>(adaptive.steps.at(-1)?.cacheCount)
expect<ReplayResult<'fixed'>>(await replay({...input, strategy:'fixed'}))
expect<ReplayResult<'adaptive'>>(await replay(input))

// @ts-expect-error Objects have no implicit byte size.
new CacheFlow({length:1, load: () => ({text:'a'})})
// @ts-expect-error An object branch still needs a byte accounting function.
new CacheFlow({length:2, load: i => i ? 'text' : {text:'a'}})
// @ts-expect-error A byte count must be numeric.
new CacheFlow({length:1, load: () => 'a', sizeOf: () => '1'})
// @ts-expect-error Indices are numbers.
flow.read('0')
// @ts-expect-error Pass a signal, not a controller.
flow.save(0, {signal:controller})
// @ts-expect-error The current cursor can be absent before the first request.
expect<number>(flow.snapshot().position)
// @ts-expect-error A miss returns undefined.
expect<string>(cache.get(7))
// @ts-expect-error Capacity is read-only.
cache.capacityBytes = 0
// @ts-expect-error A typed pool enforces a consistent result type.
textPool.request('bad', () => 23)
// @ts-expect-error No unrecognized priorities.
pool.request('bad', () => 1, {kind:'urgent'})
// @ts-expect-error The public API does not support an LRU strategy name.
replay({...input, strategy:'lru'})
// @ts-expect-error A trace needs numeric positions.
compare({trace:['1'], length:2})
// @ts-expect-error The book length is required even for a partial trace.
replay({trace:[2]})
