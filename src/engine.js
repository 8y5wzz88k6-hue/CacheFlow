import { AccessPolicy } from './policy.js'
import { RequestPool } from './pool.js'
import { ByteCache, checkSize } from './cache.js'

const utf8 = new TextEncoder()
function measure(value) {
  if (typeof value === 'string') return Math.max(1, utf8.encode(value).length)
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return Math.max(1, value.byteLength)
  throw new TypeError('Provide sizeOf for values other than strings, ArrayBuffers and typed views')
}

const abortClosed = () => new DOMException('Stream closed', 'AbortError')

// A short history of cursor changes is sufficient to recognize a return to
// a previously read span. Never infer a jump destination from a chapter id.
function refine(decision, recent, index) {
  const {direction,reason,offsets} = decision
  const one = (step,why) => ({...decision,direction:step,offsets:[step],reason:why})
  if (reason === 'direction-change' && recent.includes(index+direction)) {
    return one(direction,'known-reversal')
  }
  if (reason === 'reacquiring') {
    // An earlier run of at least two steps in this same direction gives
    // context to the first adjacent pair after a series of directory seeks.
    for (let i=2;i<recent.length;i++) {
      if (recent[i]-recent[i-1] === direction && recent[i-1]-recent[i-2] === direction) {
        return one(direction,'resumed-run')
      }
    }
  }
  if (reason === 'non-adjacent' && recent.includes(index)) {
    let next
    for (let i=0;i<recent.length-1;i++) {
      if (recent[i] !== index) continue
      const delta = recent[i+1] - index
      if (Math.abs(delta)!==1 || (next && next!==delta)) return decision
      next = delta
    }
    if (next) return one(next,'known-successor')
  }
  const continuing = recent.length>=3 && recent.slice(-3).every((n,k)=>index-n === (3-k)*direction)
  if (!recent.includes(index) || continuing) return decision
  // Stop at the first unseen chapter when traversing a hot loop.
  const end = offsets.findIndex(d=>!recent.includes(index+d))
  return end<0 ? decision : {...decision,offsets:offsets.slice(0,end),reason:'local-reuse'}
}

// One instance represents one immutable, indexed stream and one navigation cursor.
// Make a new instance on a source/revision change, even if indices happen to match.
export class CacheFlow {
  #cache
  #pool
  #policy
  #length
  #strategy
  #load
  #sizeOf
  #now
  #closed = false
  #cursor
  #readyAt
  #recent = []
  #weights = new Map()
  #unused = new Set()
  #generation = 0
  #plan
  #issued = []
  #pending = new Map()
  #arrivals = new Map()
  #speculations = new Map()
  #tasks = new Set()
  #sizeEstimate
  #enabled
  #numbers = {
    requests: 0, hits: 0, joined: 0, misses: 0, transferredBytes: 0, peakBytes: 0,
    prefetched: 0, prefetchedBytes: 0, useful: 0, usefulBytes: 0, evictions: 0, bypassed: 0
  }

  constructor({
    length, load, capacityBytes = 4 * 1024 * 1024, sizeOf = measure, strategy = 'adaptive',
    maxLookahead = 2, concurrency = 4, speculativeLimit, now = () => performance.now()
  } = {}) {
    if (!Number.isSafeInteger(length) || length < 1) throw new RangeError('length must be a positive safe integer')
    if (![load, sizeOf, now].every(fn => typeof fn === 'function')) throw new TypeError('load, sizeOf and now must be functions')
    if (!['demand', 'fixed', 'adaptive'].includes(strategy)) throw new RangeError('invalid strategy')
    this.#length = length
    this.#load = load
    this.#sizeOf = sizeOf
    this.#now = now
    this.#strategy = strategy
    this.#enabled = speculativeLimit !== 0 && maxLookahead !== 0
    this.#cache = new ByteCache(capacityBytes)
    this.#policy = new AccessPolicy({maxLookahead})
    this.#plan = this.#policy.snapshot()
    this.#pool = new RequestPool({ concurrency, speculativeLimit, onEvent: ({type, key, id, kind}) => {
      const index = Number(key)
      if (type === 'queued') this.#pending.set(index, id)
      if (type === 'complete' || type === 'abort' || type === 'error') {
        // Commit synchronously at the same boundary as single-flight release.
        // Waiting for a consumer's .then() would leave a one-microtask hole.
        if (type === 'complete' && !this.#closed) this.#admit(index, this.#arrivals.get(id), kind)
        this.#arrivals.delete(id)
        if (this.#pending.get(index) === id) this.#pending.delete(index)
      }
    }})
  }

  #check(index, signal) {
    if (this.#closed) throw abortClosed()
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.#length) throw new RangeError('index outside stream')
    if (signal != null) signal.throwIfAborted()
  }

  #predict(index) {
    if (this.#strategy === 'adaptive') {
      if (this.#recent.at(-1) === index) return this.#plan
      const decision = this.#policy.observe(index)
      const plan = this.#enabled ? refine(decision,this.#recent,index) : decision
      this.#recent.push(index)
      if (this.#recent.length > 16) this.#recent.shift()
      return plan
    }
    return {mode: this.#strategy, direction: 0, confidence: 0,
      offsets: this.#strategy === 'fixed' ? [1,-1] : [], reason: this.#strategy}
  }

  #track(task) {
    this.#tasks.add(task)
    const remove = () => this.#tasks.delete(task)
    task.then(remove, remove)
    return task
  }

  // Keep the current item ahead of late reads, and nearer predictions ahead of
  // distant ones. A record reaches this point only once, on pool completion.
  #admit(index, record, kind) {
    const {bytes, speculative, duration} = record
    const stats = this.#numbers
    this.#policy.sample({loadMs: duration})
    this.#sizeEstimate = this.#sizeEstimate === undefined ? bytes : 0.75 * this.#sizeEstimate + 0.25 * bytes
    // Only a byte count survives eviction. No references to payloads.
    if (this.#strategy === 'adaptive') {
      this.#weights.delete(index)
      this.#weights.set(index,bytes)
      if (this.#weights.size>32) this.#weights.delete(this.#weights.keys().next().value)
    }
    stats.transferredBytes += bytes
    if (speculative) {
      stats.prefetched++
      stats.prefetchedBytes += bytes
    }
    const keep = this.#cursor !== undefined && this.#cursor !== index ? [this.#cursor] : []
    if (kind === 'prefetch' && this.#cursor !== undefined) {
      for (const offset of this.#plan.offsets) {
        const other = this.#cursor + offset
        if (other === index) break
        keep.push(other)
      }
    }
    const {stored, evicted} = this.#cache.put(index, record, bytes, keep, this.#unused)
    for (const victim of evicted) this.#unused.delete(victim)
    if (stored && kind === 'prefetch' && this.#strategy === 'adaptive') this.#unused.add(index)
    stats.evictions += evicted.length
    if (!stored) stats.bypassed++
    stats.peakBytes = Math.max(stats.peakBytes, this.#cache.usedBytes)
  }

  #request(index, kind, signal) {
    return this.#pool.request(String(index), async upstream => {
      const start = this.#now()
      const value = await this.#load(index, upstream)
      upstream.throwIfAborted()
      const duration = Math.max(0, this.#now() - start)
      if (!Number.isFinite(duration)) throw new RangeError('invalid clock')
      const bytes = checkSize(this.#sizeOf(value, index))
      upstream.throwIfAborted()
      const record = {value, bytes, duration, speculative: kind === 'prefetch', used: false}
      this.#arrivals.set(this.#pending.get(index), record)
      return record
    }, {kind, signal})
  }

  #consume(index,record) {
    if (record.speculative && !record.used) {
      if (this.#cache.peek(index) === record) this.#unused.delete(index)
      record.used = true
      this.#numbers.useful++
      this.#numbers.usefulBytes += record.bytes
    }
    return record.value
  }

  #releaseExcept(targets, generation) {
    for (const [index, controller] of this.#speculations) {
      // abort() dispatches synchronously. A loader can call read() from its
      // handler and install another plan while this iterator is still alive.
      if (this.#closed || generation !== this.#generation) break
      if (targets.includes(index)) continue
      this.#speculations.delete(index)
      controller.abort()
    }
  }

  #schedule(targets, generation, early = false) {
    const current = this.#cache.peek(this.#cursor)
    const reserve = early ? this.#weights.get(this.#cursor) ?? this.#sizeEstimate : 0
    let budget = this.#cache.capacityBytes - (current?.bytes ?? reserve ?? 0)
    for (const index of targets) {
      if (this.#closed || generation !== this.#generation) break
      const entry = this.#cache.peek(index)
      const estimate = entry?.bytes ?? this.#weights.get(index) ?? this.#sizeEstimate ?? 1
      // Check an online estimate, never consult future object sizes. The hard
      // admission check remains necessary for heterogeneous or growing objects.
      if (this.#strategy === 'adaptive' && estimate > budget) {
        // On a confirmed, latency-bound run the reader may join the next
        // request before it completes. Only allow the nearest candidate.
        // Admission still protects the current item even if we guessed wrong.
        if (early || index !== targets[0] || this.#plan.reason !== 'latency-bound'
            || estimate > this.#cache.capacityBytes) break
        this.#plan = {...this.#plan,reason:'in-flight-handoff',offsets:this.#plan.offsets.slice(0,1)}
      }
      budget -= estimate
      if (entry || this.#pool.has(String(index)) || this.#speculations.has(index) || this.#issued.includes(index)) continue
      const controller = new AbortController()
      this.#speculations.set(index, controller)
      this.#issued.push(index)
      const release = () => {
        if (this.#speculations.get(index) === controller) this.#speculations.delete(index)
      }
      // Failures remain observable in pool.stats(); explicit reads may retry.
      this.#track(this.#request(index, 'prefetch', controller.signal).then(release, release))
      if (early) break
    }
  }

  read(index, {signal} = {}) {
    return this.#track(this.#access(index, signal))
  }

  async #access(index, signal) {
    this.#check(index, signal)
    const currentTime = this.#now()
    if (!Number.isFinite(currentTime)) throw new RangeError('invalid clock')
    if (this.#readyAt !== undefined) this.#policy.sample({dwellMs: Math.max(0, currentTime - this.#readyAt)})
    this.#readyAt = undefined
    const generation = ++this.#generation
    this.#cursor = index
    this.#plan = this.#predict(index)
    this.#issued = []
    const targets = this.#enabled ? this.#plan.offsets.map(d => index + d).filter(i => i >= 0 && i < this.#length) : []
    const stats = this.#numbers
    stats.requests++
    const resident = this.#cache.get(index)
    const joining = !resident && this.#pool.has(String(index))
    if (resident) stats.hits++
    else if (joining) stats.joined++
    else stats.misses++

    // Attach first. Cancelling an in-flight prefetch before its new reader
    // subscribes would abort it and immediately reissue the same transfer.
    const overlap = joining && this.#strategy === 'adaptive' && this.#speculations.has(index)
      && this.#plan.mode === 'sequential' && targets.length === 1
    const waiting = resident ? null : this.#request(index, 'demand', signal)
    this.#releaseExcept(targets, generation)
    // A reader catching up with a prefetch has already provided a new
    // direction sample. Overlap a single neighbor with the remaining wait.
    // A deeper plan already has its own latency compensation.
    if (overlap) this.#schedule(targets, generation, true)
    let record
    try {
      record = resident ?? await waiting
      this.#check(index, signal)
    } catch (error) {
      this.#releaseExcept([],generation)
      throw error
    }
    const value = this.#consume(index,record)
    if (generation === this.#generation) {
      this.#readyAt = this.#now()
      this.#schedule(targets, generation)
    }
    return value
  }

  // Fetch for an explicit save without changing the reading cursor. Persistence
  // belongs to the caller; the in-memory cache is always disposable.
  save(index, {signal} = {}) {
    return this.#track(this.#save(index, signal))
  }

  async #save(index, signal) {
    this.#check(index, signal)
    const entry = this.#cache.get(index) ?? await this.#request(index, 'save', signal)
    this.#check(index, signal)
    return this.#consume(index,entry)
  }

  stats() {
    const s = this.#numbers, pool = this.#pool.stats()
    return {...s, usedBytes: this.#cache.usedBytes, capacityBytes: this.#cache.capacityBytes,
      loads: pool.started, aborted: pool.cancelledRunning, failed: pool.failed,
      hitRate: s.requests ? s.hits / s.requests : 0,
      wasted: s.prefetched - s.useful, wastedBytes: s.prefetchedBytes - s.usefulBytes,
      pool}
  }

  snapshot() {
    return {...this.#plan, offsets: [...this.#plan.offsets], position: this.#cursor,
      cache: this.#cache.keys(), prefetch: [...this.#issued], pending: [...this.#pending.keys()],
      usedBytes: this.#cache.usedBytes, closed: this.#closed}
  }

  async idle() {
    do {
      await Promise.allSettled([...this.#tasks, this.#pool.idle()])
    } while (this.#tasks.size || this.#pool.stats().running)
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.#generation++
    this.#pool.close(abortClosed())
    this.#speculations.clear()
    this.#arrivals.clear()
    this.#weights.clear()
    this.#unused.clear()
    this.#cache.clear()
  }
}
