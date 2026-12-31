// A keyed task may have several clients. Only the pool owns its upstream signal.
const kinds = ['demand', 'save', 'prefetch']
const noop = () => {}
const abortError = message => new DOMException(message, 'AbortError')
const before = (a, b) => a.rank < b.rank || (a.rank === b.rank && a.id < b.id)

// Stable indexed heap. Cancelling or reprioritizing a queued job costs O(log n)
// and keeps its original admission order, without retaining stale heap entries.
class ReadyQueue {
  #items = []

  get size() { return this.#items.length }
  get first() { return this.#items[0] }

  add(job) {
    job.position = this.#items.push(job) - 1
    this.reorder(job)
  }

  remove(job) {
    const pos = job.position
    const tail = this.#items.pop()
    job.position = -1
    if (tail !== job) {
      this.#items[pos] = tail
      tail.position = pos
      this.reorder(tail)
    }
  }

  reorder(job) {
    const items = this.#items
    let pos = job.position
    while (pos > 0) {
      const parent = Math.floor((pos - 1) / 2)
      if (!before(job, items[parent])) break
      items[pos] = items[parent]
      items[pos].position = pos
      pos = parent
    }
    while (pos * 2 + 1 < items.length) {
      let child = pos * 2 + 1
      if (child + 1 < items.length && before(items[child + 1], items[child])) child++
      if (!before(items[child], job)) break
      items[pos] = items[child]
      items[pos].position = pos
      pos = child
    }
    items[pos] = job
    job.position = pos
  }
}

/**
 * Single-flight request scheduler. Keys must include all context relevant to
 * sharing a result. A second subscriber supplies no replacement loader.
 * The pool does not cache settled values.
 */
export class RequestPool {
  #concurrency
  #speculativeLimit
  #onEvent
  #jobs = new Map()
  #ready = new ReadyQueue()
  #running = 0
  #runningPrefetch = 0
  #aborting = 0
  #subscribers = 0
  #nextId = 1
  #closed = false
  #closeReason
  #draining = false
  #events = []
  #waiters = []
  #totals = {
    started: 0, completed: 0, failed: 0, cancelled: 0, joined: 0, promoted: 0,
    cancelledQueued: 0, cancelledRunning: 0, cancelledSubscribers: 0,
    peakRunning: 0, peakQueued: 0
  }

  constructor({
    concurrency = 4, speculativeLimit = Math.max(1, concurrency - 1), onEvent = noop
  } = {}) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new RangeError('concurrency must be a positive safe integer')
    }
    if (!Number.isSafeInteger(speculativeLimit) || speculativeLimit < 0 || speculativeLimit > concurrency) {
      throw new RangeError('speculativeLimit must be an integer between 0 and concurrency')
    }
    if (typeof onEvent !== 'function') throw new TypeError('onEvent must be a function')
    this.#concurrency = concurrency
    this.#speculativeLimit = speculativeLimit
    this.#onEvent = onEvent
  }

  request(key, loader, options = {}) {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(this.#closeReason)
      const { kind = 'demand', signal } = options
      const rank = kinds.indexOf(kind)
      if (typeof key !== 'string' || !key.length) throw new TypeError('key must be a non-empty string')
      if (typeof loader !== 'function') throw new TypeError('loader must be a function')
      if (rank === -1) throw new TypeError('kind must be demand, save or prefetch')
      if (signal != null && (typeof signal.aborted !== 'boolean' ||
          typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
        throw new TypeError('signal must be an AbortSignal')
      }
      if (signal?.aborted) return reject(signal.reason ?? abortError('Request aborted'))
      if (kind === 'prefetch' && !this.#speculativeLimit) {
        return reject(abortError('Prefetch disabled'))
      }

      const current = this.#jobs.get(key)
      const job = current ?? {
        id: this.#nextId++, key, loader, initialKind: kind, rank, position: -1,
        clients: new Set(), counts: [0, 0, 0], controller: new AbortController()
      }
      const client = { rank, resolve, reject, signal }
      if (signal) {
        client.abort = () => this.#detach(job, client, signal.reason ?? abortError('Request aborted'))
        signal.addEventListener('abort', client.abort, { once: true })
      }
      job.clients.add(client)
      job.counts[rank]++
      this.#subscribers++
      if (current) {
        this.#totals.joined++
        this.#reclassify(job, 'join', rank)
      } else {
        this.#jobs.set(key, job)
        this.#ready.add(job)
        this.#totals.peakQueued = Math.max(this.#totals.peakQueued, this.#ready.size)
        this.#record(job, 'queued')
      }
      this.#drain()
    })
  }

  #release(job, client) {
    job.clients.delete(client)
    job.counts[client.rank]--
    this.#subscribers--
    client.signal?.removeEventListener('abort', client.abort)
  }

  #detach(job, client, reason) {
    if (!job.clients.has(client)) return
    this.#release(job, client)
    this.#totals.cancelledSubscribers++
    client.reject(reason)
    if (job.clients.size) this.#reclassify(job, 'detach', client.rank)
    else this.#cancel(job, reason)
    this.#drain()
  }

  #reclassify(job, type, requestRank) {
    const previous = job.rank
    job.rank = job.counts.findIndex(count => count > 0)
    this.#record(job, type, { requestKind: kinds[requestRank] })
    if (previous === job.rank) return
    if (job.position >= 0) this.#ready.reorder(job)
    else {
      // A running demand can become speculative again. Never preempt a live
      // subscriber; stop admitting new prefetches until the count falls.
      if (kinds[previous] === 'prefetch') this.#runningPrefetch--
      if (kinds[job.rank] === 'prefetch') this.#runningPrefetch++
    }
    const promoted = job.rank < previous
    if (promoted) this.#totals.promoted++
    this.#record(job, promoted ? 'promote' : 'demote', { previousKind: kinds[previous] })
  }

  #cancel(job, reason) {
    // Release the key before dispatching abort. A listener may immediately retry.
    this.#jobs.delete(job.key)
    this.#totals.cancelled++
    if (job.position >= 0) {
      this.#ready.remove(job)
      this.#totals.cancelledQueued++
    } else {
      this.#aborting++
      this.#totals.cancelledRunning++
    }
    this.#record(job, 'abort', { reason })
    job.controller.abort(reason)
  }

  async #run(job) {
    // Do not expose the internal job as the loader's `this` value.
    const { loader, controller } = job
    let value
    try {
      value = await loader(controller.signal)
    } catch (reason) {
      this.#finish(job, false, reason)
      return
    }
    this.#finish(job, true, value)
  }

  #finish(job, ok, result) {
    this.#running--
    if (kinds[job.rank] === 'prefetch') this.#runningPrefetch--
    if (job.controller.signal.aborted) {
      // An uncooperative loader held its physical slot until this instant.
      // Its key may already belong to a new generation of the same request.
      this.#aborting--
    } else {
      this.#jobs.delete(job.key)
      if (ok) {
        this.#totals.completed++
        this.#record(job, 'complete')
      } else {
        this.#totals.failed++
        this.#record(job, 'error', { reason: result })
      }
      for (const client of job.clients) {
        this.#release(job, client)
        if (ok) client.resolve(result)
        else client.reject(result)
      }
    }
    this.#drain()
  }

  #record(job, type, detail) {
    if (this.#onEvent === noop) return
    this.#events.push({
      type, id: job.id, key: job.key, kind: kinds[job.rank],
      initialKind: job.initialKind, subscribers: job.clients.size, ...detail
    })
  }

  #flushEvents() {
    // A callback may enqueue, abort or close. Deliver the resulting snapshots
    // in order without recursively entering the scheduler.
    const notify = this.#onEvent
    for (const event of this.#events) {
      try {
        const result = notify(event)
        if (result?.then) Promise.resolve(result).catch(noop)
      } catch {
        // An observer cannot fail the load it is measuring.
      }
    }
    this.#events.length = 0
  }

  #drain() {
    if (this.#draining) return
    this.#draining = true
    try {
      for (;;) {
        this.#flushEvents()
        if (this.#closed || !this.#ready.size || this.#running >= this.#concurrency) break
        const job = this.#ready.first
        const speculative = kinds[job.rank] === 'prefetch'
        if (speculative && this.#runningPrefetch >= this.#speculativeLimit) break
        this.#ready.remove(job)
        this.#running++
        if (speculative) this.#runningPrefetch++
        this.#totals.started++
        this.#totals.peakRunning = Math.max(this.#totals.peakRunning, this.#running)
        this.#record(job, 'start')
        this.#flushEvents()
        if (job.controller.signal.aborted) this.#finish(job)
        else this.#run(job)
      }
    } finally {
      this.#draining = false
      if (!this.#running && !this.#ready.size) {
        for (const resolve of this.#waiters) resolve()
        this.#waiters.length = 0
      }
    }
  }

  close(reason = abortError('Request pool closed')) {
    if (this.#closed) return
    this.#closed = true
    this.#closeReason = reason
    for (const job of this.#jobs.values()) {
      for (const client of job.clients) {
        this.#release(job, client)
        this.#totals.cancelledSubscribers++
        client.reject(reason)
      }
      this.#cancel(job, reason)
    }
    this.#drain()
  }

  idle() {
    if (!this.#draining && !this.#running && !this.#ready.size) return Promise.resolve()
    return new Promise(resolve => this.#waiters.push(resolve))
  }

  // An abort callback can synchronously retry before queued event observers run.
  // Check the live registry for admission decisions, rather than an event log.
  has(key) {
    return !this.#closed && this.#jobs.has(key)
  }

  stats() {
    return {
      running: this.#running, queued: this.#ready.size, subscribers: this.#subscribers,
      runningPrefetch: this.#runningPrefetch, aborting: this.#aborting, closed: this.#closed,
      ...this.#totals
    }
  }
}
