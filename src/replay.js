import { CacheFlow } from './engine.js'

const strategies = {demand:'按需加载', fixed:'固定双向', adaptive:'CacheFlow'}
const kib = 1024

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name + ' must be an integer in [' + min + ', ' + max + ']')
  }
}

// A task boundary drains the real pool's promise reactions, including children
// enqueued by those reactions. No guessed count of microtasks or wall-clock sleeps.
function checkpoint() {
  if (typeof setImmediate === 'function') return new Promise(resolve => setImmediate(resolve))
  return new Promise(resolve => {
    const {port1, port2} = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      port2.close()
      resolve()
    }
    port2.postMessage(0)
  })
}

function virtualSource(latencyMs, sizeKiB) {
  let time = 0
  const scheduled = new Set()
  const next = () => Math.min(...Array.from(scheduled, job => job.due))

  function load(position, signal) {
    return new Promise((resolve, reject) => {
      const job = {due:time+latencyMs, complete() {
        signal.removeEventListener('abort', cancel)
        scheduled.delete(job)
        // Deterministic sizes, independent of access order. Data is represented
        // by a descriptor; capacity tracks modeled payload bytes, not JS heap.
        const weight = sizeKiB ?? 32 + 8 * (position % 7)
        resolve({position, bytes:weight*kib})
      }}
      function cancel() {
        scheduled.delete(job)
        reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, {once:true})
      scheduled.add(job)
    })
  }

  async function advance(deadline) {
    while (next() <= deadline) {
      time = next()
      for (const job of [...scheduled]) if (job.due === time) job.complete()
      await checkpoint()
    }
    time = deadline
  }

  async function untilReady(task) {
    let done = false, error
    task.then(() => {done=true}, reason => {done=true; error=reason})
    await checkpoint()
    while (!done) {
      const due = next()
      if (!Number.isFinite(due)) throw new Error('Unresolved demand without a scheduled completion')
      await advance(due)
    }
    if (error) throw error
    return task
  }
  return {now:()=>time, load, advance, untilReady}
}

/** Replay sequential demand. Only the driver owns the trace, never the engine. */
export async function replay({
  trace, length, strategy='adaptive', capacityKiB=256, latencyMs=80, dwellMs=120,
  sizeKiB, maxLookahead=2
} = {}) {
  integer(length, 1, 1_000_000, 'length')
  integer(capacityKiB, 1, 1_048_576, 'capacityKiB')
  integer(latencyMs, 1, 60_000, 'latencyMs')
  integer(dwellMs, 0, 600_000, 'dwellMs')
  if (sizeKiB !== undefined) integer(sizeKiB, 1, 1_048_576, 'sizeKiB')
  if (!Array.isArray(trace) || !trace.length || trace.length > 10000) {
    throw new RangeError('trace must contain 1 to 10000 indices')
  }
  const positions = Array.from(trace)
  for (const position of positions) integer(position, 0, length-1, 'position')
  const clock = virtualSource(latencyMs, sizeKiB)
  const engine = new CacheFlow({
    length, strategy, capacityBytes:capacityKiB*kib, maxLookahead, concurrency:4,
    now:clock.now, load:clock.load, sizeOf:entry=>entry.bytes
  })
  const steps = []
  try {
    for (const [index, position] of positions.entries()) {
      const startMs = clock.now()
      const before = engine.stats()
      const loaded = await clock.untilReady(engine.read(position))
      if (loaded.position !== position) throw new Error('Mismatched demand result')
      const readyMs = clock.now()
      await clock.advance(readyMs+dwellMs)
      const after = engine.stats()
      const status = after.hits>before.hits ? 'hit' : after.joined>before.joined ? 'joined' : 'miss'
      const {cache,pending,prefetch,usedBytes,mode,direction,confidence,reason} = engine.snapshot()
      // Bound retained history independently of memory budget and trace size.
      // The simulation itself still uses the entire byte-limited cache.
      steps.push({index,position,status,waitMs:readyMs-startMs,startMs,readyMs,endMs:clock.now(),
        cache:cache.slice(0,128), cacheCount:cache.length, pending,prefetch,
        usedKiB:usedBytes/kib,mode,direction,confidence,reason})
    }
  } finally {
    engine.close()
    await engine.idle()
  }

  const s = engine.stats()
  const waits = steps.map(step=>step.waitMs).sort((a,b)=>a-b)
  const totalWaitMs = waits.reduce((acc,n)=>acc+n,0)
  return { id:strategy, name:strategies[strategy], steps, stats:{
    requests:s.requests, hits:s.hits, joined:s.joined, misses:s.misses, hitRate:s.hitRate,
    totalWaitMs, avgWaitMs:totalWaitMs/s.requests, p95WaitMs:waits[Math.ceil(0.95*s.requests)-1],
    elapsedMs:clock.now(), loads:s.loads, aborted:s.aborted, transferredKiB:s.transferredBytes/kib,
    prefetched:s.prefetched, useful:s.useful, wasted:s.wasted, wastedKiB:s.wastedBytes/kib,
    evictions:s.evictions, peakKiB:s.peakBytes/kib
  }}
}

export function compare(options) {
  return Promise.all(Object.keys(strategies).map(strategy => replay({...options, strategy})))
}

// Pareto frontier for one trace. At each load count the fastest candidate
// comes first. Only strict reductions in wait improve the previous solution.
export function loadFrontier(runs) {
  const seen = new Set()
  const candidates = runs.map(({id,stats:{loads,totalWaitMs:waitMs}})=>{
    if (!Object.hasOwn(strategies,id) || seen.has(id)) throw new RangeError('Expected unique strategies')
    seen.add(id)
    integer(loads,0,Number.MAX_SAFE_INTEGER,'loads')
    integer(waitMs,0,Number.MAX_SAFE_INTEGER,'totalWaitMs')
    return {id,loads,waitMs}
  })
  candidates.sort((a,b)=>a.loads-b.loads || a.waitMs-b.waitMs)
  const points = []
  for (const {id,loads,waitMs} of candidates) {
    const last = points.at(-1)
    if (!last || waitMs < last.waitMs) points.push({loads,waitMs,strategies:[id]})
    else if (waitMs === last.waitMs && loads === last.loads) last.strategies.push(id)
  }
  return points
}
