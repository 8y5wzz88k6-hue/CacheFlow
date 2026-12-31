import test from 'node:test'
import assert from 'node:assert/strict'
import { CacheFlow } from '../src/engine.js'
import { replay } from '../src/replay.js'

test('a key remains joinable or cached at each promise boundary during completion', async () => {
  const gate = Promise.withResolvers()
  let calls = 0
  const stream = new CacheFlow({
    length: 1, strategy: 'demand',
    load() { calls++; return gate.promise }
  })
  const first = stream.read(0)
  const reads = [first]
  let finished = false
  first.then(() => { finished = true })
  gate.resolve('a')
  // Enter again between successive reactions, including the handover from
  // single-flight to the byte cache. Every caller must see the same transfer.
  for (let turn = 0; turn < 16 && !finished; turn++) {
    await Promise.resolve()
    reads.push(stream.read(0))
  }
  assert.ok((await Promise.all(reads)).every(value => value === 'a'))
  assert.equal(calls, 1)
  assert.equal(stream.stats().misses, 1)
  assert.deepEqual(stream.snapshot().pending, [])
  stream.close()
})

test('a loader navigating synchronously cannot issue the rest of the obsolete plan', async () => {
  let jumped
  const calls = []
  const stream = new CacheFlow({
    length: 8, strategy: 'fixed',
    load(index) {
      calls.push(index)
      if (index === 5) jumped = stream.read(0)
      return String(index)
    }
  })
  assert.equal(await stream.read(4), '4')
  assert.equal(await jumped, '0')
  await stream.idle()
  assert.deepEqual(calls, [4, 5, 0, 1])
  assert.equal(stream.snapshot().position, 0)
  assert.deepEqual(stream.snapshot().prefetch, [1])
  assert.equal(stream.snapshot().cache.includes(5), false)
  stream.close()
})

test('a late foreground reply reaches its subscriber without evicting the active item', async () => {
  const gate = Promise.withResolvers()
  const stream = new CacheFlow({
    length: 2, capacityBytes: 1, strategy: 'demand',
    load: index => index === 0 ? gate.promise : 'b'
  })
  const old = stream.read(0)
  assert.equal(await stream.read(1), 'b')
  gate.resolve('a')
  assert.equal(await old, 'a')
  assert.equal(stream.snapshot().position, 1)
  assert.deepEqual(stream.snapshot().cache, [1])
  assert.equal(await stream.read(1), 'b')
  assert.equal(stream.stats().loads, 2)
  assert.equal(stream.stats().hits, 1)
  stream.close()
})

test('a deep prefetch queue at replay end only charges aborts for started loads', async () => {
  const run = await replay({
    trace: Array.from({ length: 49 }, (_, i) => i),
    length: 128, maxLookahead: 8, sizeKiB: 8, latencyMs: 1000, dwellMs: 1
  })
  const { loads, aborted, prefetched, misses, transferredKiB } = run.stats
  assert.ok(run.steps.at(-1).pending.length > aborted)
  assert.ok(aborted > 0)
  assert.equal(loads - aborted, prefetched + misses)
  assert.equal((loads - aborted) * 8, transferredKiB)
})

test('synchronous retry inside upstream abort is a new miss, not a join on an expired key', async () => {
  const ctrl = new AbortController()
  let retry, attempts = 0
  const stream = new CacheFlow({
    length: 1, strategy: 'demand',
    load(index, signal) {
      if (++attempts > 1) return 'fresh'
      return new Promise((_, reject) => signal.addEventListener('abort', () => {
        retry = stream.read(index)
        reject(signal.reason)
      }, { once: true }))
    }
  })
  const old = stream.read(0, { signal: ctrl.signal })
  ctrl.abort()
  await assert.rejects(old, { name: 'AbortError' })
  assert.equal(await retry, 'fresh')
  await stream.idle()
  const { misses, joined, loads } = stream.stats()
  assert.deepEqual({ misses, joined, loads }, { misses: 2, joined: 0, loads: 2 })
  stream.close()
})

test('a reentrant return to the old cursor keeps the replacement prefetch plan alive', async () => {
  const gate = Promise.withResolvers()
  let back
  const stream = new CacheFlow({
    length: 8, strategy: 'fixed',
    load(index, signal) {
      if (index !== 5 && index !== 3) return String(index)
      if (index === 5) signal.addEventListener('abort', () => {
        if (!back) back = stream.read(4)
      }, { once: true })
      return gate.promise.then(() => String(index))
    }
  })
  await stream.read(4)
  const move = stream.read(0)
  await back
  gate.resolve()
  await move
  await stream.idle()
  const { cache, position } = stream.snapshot()
  assert.equal(position, 4)
  assert.ok(cache.includes(3) && cache.includes(5))
  assert.equal(stream.stats().aborted, 1)
  stream.close()
})
