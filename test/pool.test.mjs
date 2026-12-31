import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { RequestPool } from '../src/pool.js'

const unavailable = () => { throw Error('This loader should not run') }
const observe = p => p.then(value => ({ value }), error => ({ error }))
const options = (kind, controller) => ({ kind, signal: controller?.signal })

test('pool validates limits and rejects invalid, disabled or pre-aborted requests before admission', async () => {
  for (const concurrency of [0, -1, 1.2, Infinity]) {
    assert.throws(() => new RequestPool({ concurrency }), RangeError)
  }
  for (const speculativeLimit of [-1, 1.2, 5]) {
    assert.throws(() => new RequestPool({ speculativeLimit }), RangeError)
  }
  assert.throws(() => new RequestPool({ onEvent: 1 }), TypeError)
  const pool = new RequestPool({ speculativeLimit: 0 })
  await assert.rejects(pool.request('', unavailable), TypeError)
  await assert.rejects(pool.request(1, unavailable), TypeError)
  await assert.rejects(pool.request('x', null), TypeError)
  await assert.rejects(pool.request('x', unavailable, options('warm')), TypeError)
  await assert.rejects(pool.request('x', unavailable, { signal: {} }), TypeError)
  await assert.rejects(pool.request('x', unavailable, options('prefetch')), { name: 'AbortError' })
  const reason = Error('user changed books')
  const signal = AbortSignal.abort(reason)
  await assert.rejects(pool.request('x', unavailable, { signal }), err => err === reason)
  assert.equal(pool.stats().peakQueued, 0)
  assert.equal(await pool.request('x', () => 0, options('save')), 0)
})

test('a prefetch, foreground read and offline save share one upstream with independent leases', async () => {
  const events = []
  const pool = new RequestPool({ onEvent: event => events.push(event) })
  const gate = Promise.withResolvers()
  const [p, d, s] = Array.from({ length: 3 }, () => new AbortController())
  let upstream, owner
  const speculative = observe(pool.request('book/1', function (signal) {
    owner = this
    upstream = signal
    return gate.promise
  }, options('prefetch', p)))
  const demand = observe(pool.request('book/1', unavailable, options('demand', d)))
  const save = pool.request('book/1', unavailable, options('save', s))
  assert.equal(pool.stats().subscribers, 3)
  d.abort(Error('closed reader'))
  p.abort()
  assert.equal((await demand).error, d.signal.reason)
  assert.equal((await speculative).error, p.signal.reason)
  assert.equal(upstream.aborted, false)
  assert.equal(owner, undefined)
  const value = { body: 'one' }
  gate.resolve(value)
  assert.equal(await save, value)
  s.abort()
  assert.equal(upstream.aborted, false)
  assert.deepEqual(events.map(e => e.type), [
    'queued', 'start', 'join', 'promote', 'join', 'detach', 'demote', 'detach', 'complete'
  ])
  assert.ok(events.every(e => e.id === 1 && e.initialKind === 'prefetch'))
  assert.equal(events[6].previousKind, 'demand')
  assert.equal(events.at(-1).kind, 'save')
  assert.equal(events.at(-1).subscribers, 1)
  assert.equal(pool.stats().cancelledSubscribers, 2)
  assert.equal(pool.stats().cancelled, 0)
  assert.equal(pool.stats().joined, 2)
  assert.equal(pool.stats().started, 1)
})

test('queued work retains FIFO order across promotions, demotions and removal of the initiating lease', async () => {
  const pool = new RequestPool({ concurrency: 1 })
  const gate = Promise.withResolvers()
  const held = pool.request('hold', () => gate.promise)
  const starts = [], promises = []
  const enqueue = (key, kind, ctrl) => {
    promises.push(observe(pool.request(key, () => starts.push(key), options(kind, ctrl))))
  }
  const first = new AbortController(), boost = new AbortController(), drop = new AbortController()
  enqueue('a', 'prefetch', first)
  enqueue('b', 'save')
  enqueue('c', 'demand')
  enqueue('d', 'prefetch')
  enqueue('e', 'demand', drop)
  enqueue('f', 'prefetch')
  enqueue('a', 'demand')
  enqueue('d', 'demand', boost)
  first.abort()
  boost.abort()
  drop.abort()
  assert.equal(pool.stats().queued, 5)
  assert.equal(pool.stats().promoted, 2)
  assert.equal(pool.stats().cancelled, 1)
  gate.resolve()
  await held
  const results = await Promise.all(promises)
  assert.equal(results.filter(result => result.error).length, 3)
  assert.deepEqual(starts, ['a', 'c', 'b', 'd', 'f'])
  assert.equal(pool.stats().peakRunning, 1)
})

test('a shared load can change priority without preempting an existing subscriber', async () => {
  const pool = new RequestPool({ concurrency: 3 })
  const gate = Promise.withResolvers(), controller = new AbortController()
  const starts = []
  const run = (key, kind) => pool.request(key, () => {
    starts.push(key)
    return gate.promise
  }, { kind })
  const requests = ['a', 'b', 'c', 'd'].map(key => run(key, 'prefetch'))
  assert.deepEqual(starts, ['a', 'b'])
  const demand = observe(pool.request('a', unavailable, options('demand', controller)))
  assert.deepEqual(starts, ['a', 'b', 'c'])
  controller.abort()
  assert.equal((await demand).error.name, 'AbortError')
  assert.equal(pool.stats().runningPrefetch, 3)
  requests.push(run('save', 'save'))
  assert.equal(pool.stats().queued, 2)
  gate.resolve('ok')
  assert.deepEqual(await Promise.all(requests), Array(5).fill('ok'))
  assert.deepEqual(starts, ['a', 'b', 'c', 'save', 'd'])
  assert.equal(pool.stats().peakRunning, 3)
})

test('last cancellation aborts upstream, releases its key and ignores a late successful reply', async () => {
  const pool = new RequestPool({ concurrency: 2 })
  const old = Promise.withResolvers(), fresh = Promise.withResolvers()
  const c = new AbortController()
  let retry, reason, joinableAtAbort
  const first = observe(pool.request('x', signal => {
    signal.addEventListener('abort', () => {
      reason = signal.reason
      joinableAtAbort = pool.has('x')
      retry = pool.request('x', () => fresh.promise)
    }, { once: true })
    return old.promise
  }, { signal: c.signal }))
  c.abort(Error('superseded'))
  assert.equal((await first).error, reason)
  assert.equal(joinableAtAbort, false)
  assert.equal(pool.has('x'), true)
  assert.equal(pool.stats().running, 2)
  assert.equal(pool.stats().aborting, 1)
  old.resolve('stale')
  await Promise.resolve()
  assert.equal(pool.stats().aborting, 0)
  const joined = pool.request('x', unavailable)
  fresh.resolve('fresh')
  assert.deepEqual(await Promise.all([retry, joined]), ['fresh', 'fresh'])
  assert.equal(pool.has('x'), false)
  assert.equal(pool.stats().completed, 1)
  assert.equal(pool.stats().cancelled, 1)
})

test('an aborted loader that ignores its signal retains the physical slot until settlement', async () => {
  const pool = new RequestPool({ concurrency: 1 })
  const gate = Promise.withResolvers(), c = new AbortController()
  const discarded = observe(pool.request('x', () => gate.promise, { signal: c.signal }))
  c.abort()
  let drained = false, ran = false
  const idle = pool.idle().then(() => { drained = true })
  const after = pool.request('x', () => { ran = true })
  assert.equal((await discarded).error.name, 'AbortError')
  assert.equal(drained, false)
  assert.equal(ran, false)
  assert.equal(pool.stats().queued, 1)
  gate.reject(Error('late error'))
  await Promise.all([after, idle, pool.idle()])
  assert.equal(ran, true)
  assert.equal(pool.stats().failed, 0)
  assert.equal(pool.stats().peakRunning, 1)
})

test('synchronous and asynchronous loader failures release keys and event listeners', async () => {
  const events = []
  const pool = new RequestPool({ onEvent: e => events.push(e) })
  const c = new AbortController()
  const check = () => assert.equal(getEventListeners(c.signal, 'abort').length, 0)
  const reason = Error('failed')
  await assert.rejects(pool.request('a', () => { throw reason }, { signal: c.signal }), e => e === reason)
  check()
  const p = pool.request('a', () => Promise.reject(reason), { signal: c.signal })
  const q = pool.request('a', unavailable, { signal: c.signal })
  const results = await Promise.all([observe(p), observe(q)])
  assert.ok(results.every(r => r.error === reason))
  check()
  assert.equal(await pool.request('a', () => 7, { signal: c.signal }), 7)
  check()
  assert.equal(pool.stats().failed, 2)
  assert.deepEqual(events.filter(e => e.type === 'error').map(e => e.reason), [reason, reason])
})

test('close rejects all subscribers with the first reason and drains uncooperative work', async () => {
  const pool = new RequestPool({ concurrency: 1 })
  const c = new AbortController(), gate = Promise.withResolvers()
  const reason = Error('shutdown')
  let upstream
  const all = [
    pool.request('a', s => { upstream = s; return gate.promise }, { signal: c.signal }),
    pool.request('a', unavailable, { signal: c.signal }),
    pool.request('b', unavailable, { signal: c.signal })
  ].map(observe)
  pool.close(reason)
  pool.close()
  all.push(observe(pool.request('c', unavailable)))
  assert.ok((await Promise.all(all)).every(x => x.error === reason))
  assert.equal(upstream.reason, reason)
  assert.equal(getEventListeners(c.signal, 'abort').length, 0)
  assert.equal(pool.stats().queued, 0)
  assert.equal(pool.stats().running, 1)
  assert.equal(pool.stats().cancelledSubscribers, 3)
  assert.equal(pool.stats().cancelled, 2)
  assert.equal(pool.stats().cancelledQueued, 1)
  assert.equal(pool.stats().cancelledRunning, 1)
  gate.resolve()
  await pool.idle()
  assert.equal(pool.stats().running, 0)
  assert.equal(pool.stats().closed, true)
})

test('observer reentry is ordered and callback exceptions cannot poison a load', async () => {
  const seen = []
  let nested, runs = 0
  const pool = new RequestPool({
    onEvent(e) {
      seen.push(e.type)
      if (e.type === 'queued') nested = pool.request(e.key, unavailable)
      if (e.type === 'start') return Promise.reject(Error('async observer'))
      throw Error('sync observer')
    }
  })
  const main = pool.request('x', () => ++runs, { kind: 'prefetch' })
  assert.deepEqual(await Promise.all([main, nested]), [1, 1])
  assert.deepEqual(seen, ['queued', 'join', 'promote', 'start', 'complete'])
  const closed = new RequestPool({ onEvent(e) { if (e.type === 'start') closed.close() } })
  await assert.rejects(closed.request('late', () => ++runs), { name: 'AbortError' })
  await closed.idle()
  assert.equal(closed.stats().aborting, 0)
  assert.equal(runs, 1)
})

// Reference model: keep a flat list of live keys, sort the whole queue for
// each admission, and track physical loads independently from subscribers.
async function exercise(seed, concurrency, speculativeLimit) {
  let state = seed, next = 1
  const random = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(n * state / 2 ** 32)
  }
  const pick = set => [...set][random(set.size)]
  const jobs = new Map(), clients = new Set(), running = new Set()
  const observed = [], expected = [], outcomes = []
  const pool = new RequestPool({ concurrency, speculativeLimit })
  const speculative = () => [...running].filter(j => j.rank === 2).length

  function admit() {
    const queued = [...jobs.values()].filter(j => !running.has(j))
      .sort((a, b) => a.rank - b.rank || a.id - b.id)
    for (const job of queued) {
      if (running.size >= concurrency || (job.rank === 2 && speculative() >= speculativeLimit)) break
      running.add(job)
      expected.push(job.id)
    }
  }
  function submit() {
    const key = 'item/' + random(20), rank = random(3)
    const fresh = !jobs.has(key)
    if (fresh) jobs.set(key, { id: next++, key, gate: Promise.withResolvers(), clients: new Set(), rank })
    const job = jobs.get(key)
    const c = { controller: new AbortController(), rank, job }
    clients.add(c)
    job.clients.add(c)
    job.rank = Math.min(job.rank, rank)
    const request = pool.request(key, signal => {
      observed.push(fresh ? job.id : 'wrong loader')
      job.signal = signal
      return job.gate.promise
    }, options(['demand', 'save', 'prefetch'][rank], c.controller))
    outcomes.push(observe(request).then(result => { c.result = result; return c }))
  }
  function cancel(c) {
    const { job } = c
    job.clients.delete(c)
    clients.delete(c)
    if (job.clients.size === 0) jobs.delete(job.key)
    else job.rank = Math.min(...[...job.clients].map(client => client.rank))
    c.controller.abort()
    c.expected = { error: c.controller.signal.reason }
  }
  async function settle(job) {
    running.delete(job)
    if (jobs.get(job.key) === job) jobs.delete(job.key)
    const fail = random(4) === 0
    const result = fail ? { error: Error('load ' + job.id) } : { value: job.id }
    for (const c of job.clients) {
      clients.delete(c)
      c.expected = result
    }
    if (fail) job.gate.reject(result.error)
    else job.gate.resolve(result.value)
    await Promise.resolve()
  }
  for (let step = 0; step < 700; step++) {
    const action = random(10)
    if (action < 5 || !running.size) submit()
    else if (action < 8 && clients.size) cancel(pick(clients))
    else await settle(pick(running))
    admit()
    const s = pool.stats()
    const context = 'seed ' + seed + ', step ' + step
    assert.equal(s.running, running.size, context)
    assert.equal(s.runningPrefetch, speculative(), context)
    assert.equal(s.subscribers, clients.size, context)
    assert.equal(s.queued, [...jobs.values()].filter(j => !running.has(j)).length, context)
    assert.equal(s.cancelled, s.cancelledQueued + s.cancelledRunning, context)
    assert.equal(s.started, s.running - s.aborting + s.completed + s.failed + s.cancelledRunning, context)
    assert.deepEqual(observed, expected, context)
    for (const j of running) assert.equal(j.signal.aborted, j.clients.size === 0, context)
  }
  while (running.size) {
    await settle(pick(running))
    admit()
  }
  assert.deepEqual(observed, expected)
  await pool.idle()
  for (const c of await Promise.all(outcomes)) {
    assert.deepEqual(c.result, c.expected)
    assert.equal(getEventListeners(c.controller.signal, 'abort').length, 0)
  }
  const s = pool.stats()
  assert.equal(s.completed + s.failed + s.cancelled, next - 1)
  assert.equal(s.queued + s.running + s.subscribers + s.aborting + s.runningPrefetch, 0)
}

test('seeded schedules agree with the reference model across retries, priority changes and aborts', async () => {
  await exercise(0x1212, 1, 1)
  await exercise(0x9dfc, 3, 1)
  await exercise(0x8458, 6, 5)
})
