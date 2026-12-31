import test from 'node:test'
import assert from 'node:assert/strict'
import {CacheFlow} from '../src/index.js'
import {replay} from '../src/replay.js'

const defaults = {length:24,capacityKiB:80,sizeKiB:40,latencyMs:80,dwellMs:120}

test('two-step lookahead does not also pipeline a distant third request',async()=>{
  const {steps}=await replay({...defaults,trace:[0,1,2,3,1],dwellMs:20,capacityKiB:240})
  assert.deepEqual(steps[2].pending,[3,4])
  // 4 is already warming. 5 must still be cancellable if the reader turns back.
  assert.deepEqual(steps[3].pending,[5])
  assert.equal(steps[3].cache.includes(5),false)
})

test('short repeat visits do not speculate past a previously observed turning point',async()=>{
  const trace=[1,2,3,2,1,2,1,8,9,10,11,12,1,2,3]
  const {steps}=await replay({...defaults,trace,capacityKiB:120})
  assert.deepEqual(steps.at(-1).prefetch,[])
})

test('unused speculative payloads yield to the recently read working set',async()=>{
  const result=await replay({...defaults,capacityKiB:120,trace:[0,1,2,1,0,1,2]})
  assert.deepEqual(result.steps[3].cache,[0,1,2])
  assert.equal(result.stats.loads,5)
  assert.equal(result.steps[6].status,'hit')
})

test('joining a late prefetch also pipelines the next demand without an extra load',async()=>{
  const result=await replay({...defaults,trace:[0,1,2],length:3,latencyMs:80,dwellMs:20})
  // Demand 0 is ready at 80. The read of 1 joins at 100 and starts 2.
  // The second demand is ready at 160 and the third arrives at exactly 180.
  assert.deepEqual(result.steps.map(s=>s.waitMs),[80,60,0])
  assert.equal(result.stats.loads,3)
  assert.equal(result.stats.peakKiB,80)
  assert.deepEqual(result.steps[1].prefetch,[2])
})

test('cancelling a joined foreground load releases its pipelined neighbor',async t=>{
  const pending=Promise.withResolvers()
  const signals=new Map()
  const book=new CacheFlow({length:3,load(index,signal){
    signals.set(index,signal)
    return index===0 ? 'start' : pending.promise
  }})
  t.after(async()=>{pending.resolve('cancelled'); book.close();await book.idle()})
  await book.read(0)
  const ctrl=new AbortController()
  const next=book.read(1,{signal:ctrl.signal})
  const aborted=assert.rejects(next,{name:'AbortError'})
  const pipelined=signals.has(2)
  ctrl.abort()
  await aborted
  assert.equal(pipelined,true)
  assert.equal(signals.get(2).aborted,true)
  assert.equal(book.stats().pool.subscribers,0)
})

test('a failed early request is only retried when its chapter is requested',async t=>{
  const middle=Promise.withResolvers()
  let attempts=0
  const book=new CacheFlow({length:3,load(i){
    if(i===1)return middle.promise
    if(i===2&&++attempts===1)throw new Error('late prefetch')
    return String(i)
  }})
  t.after(()=>book.close())
  await book.read(0)
  const demand=book.read(1)
  await new Promise(resolve=>setImmediate(resolve))
  const before=attempts
  middle.resolve('1')
  await demand
  await book.idle()
  assert.equal(before,1)
  assert.equal(attempts,1)
  assert.equal(await book.read(2),'2')
  assert.equal(attempts,2)
})

test('an evicted small neighbor can still fit beside a large current chapter',async t=>{
  const sizes=[8,2,10]
  const book=new CacheFlow({length:3,capacityBytes:10,load:i=>new Uint8Array(sizes[i])})
  t.after(()=>book.close())
  await book.save(1)
  await book.save(2)
  assert.deepEqual(book.snapshot().cache,[2])
  await book.read(0)
  await book.idle()
  assert.deepEqual(book.snapshot().cache,[1,0])
  assert.equal(book.stats().usedBytes,10)
  await book.read(1)
  assert.equal(book.stats().hits,1)
})

test('after a seek a proven direction can resume one chapter ahead, isolated pairs stay quiet',async()=>{
  const steady=await replay({...defaults,trace:[0,1,2,12,17,18,19]})
  assert.deepEqual(steady.steps[5].prefetch,[19])
  assert.equal(steady.steps[6].waitMs,0)
  for (const trace of [[0,12,17,18,4],[0,1,2,12,17,16,4]]) {
    const random=await replay({...defaults,trace})
    assert.deepEqual(random.steps.at(-2).prefetch,[])
  }
})

test('a reversal can recover a known evicted neighbor without pushing beyond the read span',async()=>{
  const result=await replay({...defaults,trace:[0,1,2,3,2,1,0]})
  assert.deepEqual(result.steps[4].prefetch,[1])
  assert.equal(result.steps[5].status,'hit')
  assert.deepEqual(result.steps.at(-1).prefetch,[])
})

test('returning to a previously read start reuses its unambiguous next step',async()=>{
  const result=await replay({...defaults,trace:[3,4,5,11,3,4]})
  assert.deepEqual(result.steps[4].prefetch,[4])
  assert.equal(result.steps[5].status,'hit')
})

test('a long reverse run can continue past the start of an earlier span',async()=>{
  const trace=[5,6,7,8,9,10,11,10,9,8,7,6,5,4]
  const result=await replay({...defaults,trace,capacityKiB:400})
  assert.equal(result.steps.at(-1).status,'hit')
})

test('an in-flight handoff can hide latency when only one chapter fits',async()=>{
  const settings={...defaults,trace:[0,1,2,3,4,5],capacityKiB:64,sizeKiB:48,latencyMs:90,dwellMs:20}
  const {steps,stats}=await replay(settings)
  assert.deepEqual(steps[2].pending,[3])
  assert.equal(steps[3].status,'joined')
  assert.equal(steps[3].waitMs,70)
  assert.equal(stats.peakKiB,48)
  assert.ok(steps.every(s=>s.cache.length===1 && s.cache[0]===s.position))
  const slow=await replay({...settings,dwellMs:120})
  assert.equal(slow.stats.loads,6)
  assert.equal(slow.stats.wasted,0)
})
