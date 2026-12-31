import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AccessPolicy } from '../src/policy.js'

test('idle, cold start, jump suppression and recovery use only observed positions', () => {
  const p = new AccessPolicy()
  assert.equal(p.snapshot().mode, 'idle')
  assert.deepEqual(p.observe(0).offsets, [1])
  assert.equal(p.observe(1).mode, 'sequential')
  assert.deepEqual(p.observe(24).offsets, [])
  assert.deepEqual(p.observe(7).offsets, [])
  assert.deepEqual(p.observe(8).offsets, [])
  assert.deepEqual(p.observe(9).offsets, [1])
  assert.equal(p.observe(8).mode, 'reversal')
  assert.deepEqual(p.observe(7).offsets, [-1])
  p.reset()
  assert.deepEqual(p.snapshot(), new AccessPolicy().snapshot())
})

test('repeated renders do not reinforce confidence and snapshots have no live references', () => {
  const p = new AccessPolicy()
  p.observe(17)
  const before = p.observe(18)
  const leaked = p.snapshot()
  leaked.offsets.push(500)
  for (let i = 0; i < 100; i++) assert.deepEqual(p.observe(18), before)
  assert.deepEqual(p.snapshot(), before)
  for (const n of [17,18,17,18]) assert.deepEqual(p.observe(n).offsets, [])
})

test('latency vs reading pace expands a stable run with a hard cap, then contracts', () => {
  const p = new AccessPolicy({ maxLookahead: 3 })
  p.sample({ loadMs: 110, dwellMs: 20 })
  p.observe(0)
  assert.deepEqual(p.observe(1).offsets,[1])
  p.observe(2)
  p.observe(3)
  assert.deepEqual(p.observe(4).offsets,[1,2,3])
  for (let i = 0; i < 30; i++) p.sample({loadMs: 5,dwellMs: 100})
  assert.deepEqual(p.observe(5).offsets,[1])
  assert.deepEqual(p.observe(25).offsets,[])
  p.reset()
  assert.deepEqual(p.observe(1).offsets,[1])
})

test('invalid samples and indices cannot corrupt policy state', () => {
  const p = new AccessPolicy({maxLookahead: 1})
  p.observe(3)
  const start = p.snapshot()
  for (const v of [NaN, Infinity, -1, 1.2, '0', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => p.observe(v), RangeError)
    assert.throws(() => new AccessPolicy({maxLookahead: v}), RangeError)
  }
  for (const v of [NaN, -3, Infinity, null]) assert.throws(() => p.sample({loadMs: 1,dwellMs: v}))
  assert.deepEqual(p.snapshot(), start)
  assert.deepEqual(new AccessPolicy({maxLookahead: 0}).observe(3).offsets, [])
})

test('10,000 seeded accesses bound predictions and never mix directions', () => {
  let seed = 421
  const p = new AccessPolicy({maxLookahead: 4})
  for (let i = 0; i < 10000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const k = p.observe(seed % 19)
    assert.ok(k.offsets.length <= 4 && k.confidence >= 0 && k.confidence <= 1)
    assert.ok(k.offsets.every((d,j) => d === (j+1)*k.direction))
  }
})
