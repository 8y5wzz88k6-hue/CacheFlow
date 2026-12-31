import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CacheFlow} from '../src/index.js'

const tick = () => new Promise(resolve=>setImmediate(resolve))
const deferred = () => Promise.withResolvers()

test('a sequential stream consumes reads once, respects bounds and reports real UTF-8 sizes', async () => {
  const calls=[]
  const f = new CacheFlow({length:3, capacityBytes:6, maxLookahead:1, load:i=>{calls.push(i);return '风'}})
  assert.equal(await f.read(0),'风')
  await f.idle()
  assert.deepEqual(f.snapshot().cache,[1,0])
  assert.equal(f.stats().usedBytes,6)
  await f.read(1)
  await f.idle()
  await f.read(2)
  await f.idle()
  assert.deepEqual(calls,[0,1,2])
  const s=f.stats()
  assert.equal(s.hits,2)
  assert.equal(s.transferredBytes,9)
  assert.equal(s.useful,2)
  assert.equal(s.wasted,0)
  assert.equal(s.evictions,1)
  f.close()
  assert.equal(f.stats().usedBytes,0)
  await assert.rejects(f.read(1),{name:'AbortError'})
})

test('a demand can overtake a speculative read without a duplicate or a transient abort', async () => {
  const slow = deferred(), calls=[]
  let shared
  const engine=new CacheFlow({length:2,load(i,signal){
    calls.push(i)
    if(!i)return 'A'
    shared=signal
    return slow.promise
  }})
  await engine.read(0)
  const demand = engine.read(1)
  assert.equal(shared.aborted,false)
  slow.resolve('B')
  assert.equal(await demand,'B')
  await engine.idle()
  assert.deepEqual(calls,[0,1])
  const {joined,hits,misses,prefetched,useful}=engine.stats()
  assert.deepEqual({joined,hits,misses,prefetched,useful},{joined:1,hits:0,misses:1,prefetched:1,useful:1})
})

test('a newly selected destination aborts stale work and ignores a late result',async()=>{
  let upstream
  const slow=deferred()
  const f=new CacheFlow({length:20,load(i,s){
    if(i===1){upstream=s;return slow.promise}
    return String(i)
  }})
  await f.read(0)
  assert.equal(upstream.aborted,false)
  await f.read(8)
  assert.equal(upstream.aborted,true)
  slow.resolve('obsolete')
  await f.idle()
  assert.deepEqual(f.snapshot().cache,[8,0])
  assert.equal(f.stats().aborted,1)
  assert.equal(f.stats().transferredBytes,2)
})

test('a save subscriber keeps a superseded prefetch alive and is never charged twice',async()=>{
  const slow=deferred()
  let shared
  const f=new CacheFlow({length:8,load(i,s){
    if(i===1){shared=s;return slow.promise}
    return String(i)
  }})
  await f.read(0)
  const save=f.save(1)
  await f.read(6)
  assert.equal(shared.aborted,false)
  slow.resolve('saved')
  assert.equal(await save,'saved')
  await f.idle()
  assert.equal(f.snapshot().position,6)
  assert.equal(f.stats().requests,2)
  assert.equal(f.stats().useful,1)
  assert.equal(f.stats().transferredBytes,7)
})

test('concurrent readers cancel independently and earlier completion cannot steer the latest plan',async()=>{
  const slow=deferred(), ctrl=new AbortController()
  const f=new CacheFlow({length:8,load:i=>i===0?slow.promise:String(i)})
  const a=f.read(0,{signal:ctrl.signal}), b=f.read(0)
  ctrl.abort()
  await assert.rejects(a,{name:'AbortError'})
  await f.read(6)
  slow.resolve('origin')
  assert.equal(await b,'origin')
  await f.idle()
  assert.equal(f.snapshot().position,6)
  assert.deepEqual(f.snapshot().prefetch,[])
  assert.equal(f.stats().loads,2)
})

test('speculative failure is observable, never poisons cache, and permits explicit retry',async()=>{
  let attempts=0
  const f=new CacheFlow({length:2,load:i=>{
    if(i===1&&++attempts===1)throw new Error('offline')
    return String(i)
  }})
  await f.read(0)
  await f.idle()
  assert.equal(f.stats().failed,1)
  assert.equal(await f.read(1),'1')
  assert.equal(attempts,2)
})

test('oversized foreground values bypass cache and speculation cannot evict the reader',async()=>{
  const f=new CacheFlow({length:3,capacityBytes:4,load:i=>['abc','xyz','large'][i]})
  await f.read(0)
  await f.idle()
  assert.deepEqual(f.snapshot().cache,[0])
  assert.equal(await f.read(2),'large')
  assert.ok(f.stats().peakBytes<=4)
  assert.equal(f.snapshot().cache.includes(2),false)
})

test('early abort, invalid keys, limits and byte counts do not pollute cache',async()=>{
  const f=new CacheFlow({length:4,load:i=>i?new Uint8Array(4):{}})
  for (const p of [-1,4,NaN,2.5,'1']) await assert.rejects(f.read(p),RangeError)
  await assert.rejects(f.read(1,{signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(f.stats().requests,0)
  await assert.rejects(f.read(0),/sizeOf/)
  assert.deepEqual(f.snapshot().cache,[])
  await f.read(1)
  await f.idle()
  assert.ok(f.stats().usedBytes>=4)
  assert.throws(()=>new CacheFlow({length:4,load:()=>'',strategy:'other'}))
  assert.throws(()=>new CacheFlow({length:0,load:()=>''}))
  assert.throws(()=>new CacheFlow({length:4}))
})

test('close rejects readers, blocks late commits and idle awaits underlying work',async()=>{
  const gate=deferred()
  const f=new CacheFlow({length:30,load:()=>gate.promise})
  const p=f.read(3)
  f.close()
  f.close()
  await assert.rejects(p,{name:'AbortError'})
  let idle=false
  const done=f.idle().then(()=>{idle=true})
  await tick()
  assert.equal(idle,false)
  gate.resolve('late')
  await done
  assert.equal(f.stats().usedBytes,0)
  assert.equal(f.stats().loads,1)
})

test('a tight reread loop does not flush its hot chapters with outward speculation',async()=>{
  const f = new CacheFlow({length:10, capacityBytes:4, maxLookahead:1, load:i=>String(i)})
  for(const next of [2,3,4,3,2,3,4,3,2,3,4]) {
    await f.read(next)
    await f.idle()
  }
  assert.equal(f.stats().misses,1)
  assert.ok(f.stats().loads <= 4)
  assert.ok([2,3,4].every(n=>f.snapshot().cache.includes(n)))
  f.close()
})
