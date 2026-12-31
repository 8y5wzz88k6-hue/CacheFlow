import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replay, compare, loadFrontier } from '../src/replay.js'
import { scenarios, compare as runLab } from '../lab/data.js'

const options = {trace:[0,1,2,3],length:4,capacityKiB:256,latencyMs:80,dwellMs:120,sizeKiB:48}

test('the mixed trace has three clear breakpoints for a cap on started loads',async()=>{
  const results = await runLab()
  assert.deepEqual(loadFrontier(results),[
    {loads:21,waitMs:1680,strategies:['demand']},
    {loads:26,waitMs:800,strategies:['adaptive']},
    {loads:38,waitMs:640,strategies:['fixed']}
  ])
  assert.deepEqual(results.map(r=>r.id),['demand','fixed','adaptive'])
  assert.deepEqual(loadFrontier([]),[])
  assert.throws(()=>loadFrontier([{id:'demand',stats:{loads:-1,totalWaitMs:10}}]),RangeError)
  assert.throws(()=>loadFrontier([results[0],results[0]]))
})

test('load frontier matches exhaustive budget filtering, including equality and ties',()=>{
  const ids=['demand','fixed','adaptive']
  // Each strategy has 3 choices of cost and 3 of wait time, giving 729 assignments.
  for (let assignment=0;assignment<729;assignment++) {
    const rows=ids.map((id,i)=>{
      const n=Math.floor(assignment/(9**i))%9
      return {id,stats:{loads:n%3+1,totalWaitMs:Math.floor(n/3)}}
    })
    const frontier=loadFrontier(rows)
    for (let budget=0;budget<=4;budget++) {
      const options=rows.filter(r=>r.stats.loads<=budget)
      const waitMs=Math.min(...options.map(r=>r.stats.totalWaitMs))
      const fastest=options.filter(r=>r.stats.totalWaitMs===waitMs)
      const loads=Math.min(...fastest.map(r=>r.stats.loads))
      const strategies=fastest.filter(r=>r.stats.loads===loads).map(r=>r.id)
      const best=frontier.findLast(row=>row.loads<=budget)
      assert.deepEqual(best,options.length ? {waitMs,loads,strategies} : undefined)
    }
  }
})

test('causal clock charges the first load and resolves completions at an exact boundary before a read',async()=>{
  const a=await replay({...options,strategy:'adaptive',dwellMs:80})
  assert.deepEqual(a.steps.map(s=>s.waitMs),[80,0,0,0])
  assert.deepEqual(a.steps.map(s=>s.status),['miss','hit','hit','hit'])
  assert.equal(a.stats.elapsedMs,400)
  assert.equal(a.stats.useful,3)
  assert.equal(a.stats.wasted,0)
  assert.equal(a.stats.transferredKiB,192)
  assert.equal(a.stats.p95WaitMs,80)
})

test('an in-flight prefetch is a partial wait, not a free hit or a second load',async()=>{
  const {stats,steps}=await replay({...options,trace:[0,1],length:2,dwellMs:20})
  assert.deepEqual(steps.map(s=>s.status),['miss','joined'])
  assert.equal(steps[1].waitMs,60)
  assert.equal(stats.loads,2)
  assert.equal(stats.hitRate,0)
  assert.equal(stats.useful,1)
})

test('aborted transfers are separate from completed but unused bytes',async()=>{
  const {stats}=await replay({...options,trace:[0,3],dwellMs:10})
  assert.equal(stats.aborted,1)
  assert.equal(stats.transferredKiB,96)
  assert.equal(stats.wasted,0)
  const end=await replay({...options,trace:[0]})
  assert.equal(end.stats.wastedKiB,48)
})

test('a prefix is independent of unseen navigation and remains deterministic across runs',async()=>{
  const before=await compare(options)
  const longer=await compare({...options,trace:[0,1,2,3,0,3,1]})
  assert.deepEqual(before, await compare(options))
  for(const [i,r] of before.entries())assert.deepEqual(r.steps,longer[i].steps.slice(0,4))
})

test('all supplied traces reconcile event counts, clock and budgets for multiple timing regimes',async()=>{
  for(const s of scenarios){
    assert.equal(s.trace.length,24)
    for(const dwellMs of [10,80,120]){
      const results=await runLab({scenario:s.id,dwellMs,capacityKiB:96})
      assert.deepEqual(results.map(r=>r.id),['demand','fixed','adaptive'])
      for(const {id,steps,stats:m} of results){
        assert.equal(m.requests,24)
        assert.equal(m.hits+m.joined+m.misses,m.requests)
        assert.equal(m.useful+m.wasted,m.prefetched)
        assert.equal(m.totalWaitMs+24*dwellMs,m.elapsedMs)
        assert.ok(m.peakKiB<=96)
        assert.equal(m.loads-m.aborted,m.prefetched+m.misses)
        if(id==='demand')assert.equal(m.prefetched,0)
        for(const [i,step] of steps.entries()){
          assert.equal(step.position,s.trace[i])
          assert.equal(step.startMs+step.waitMs,step.readyMs)
          assert.equal(step.endMs,step.readyMs+dwellMs)
          assert.ok(step.usedKiB<=96)
          assert.equal(step.cache.length,new Set(step.cache).size)
          for(const x of [...step.cache,...step.pending,...step.prefetch])assert.ok(x>=0&&x<s.length)
        }
      }
    }
  }
})

test('custom lab scenarios are plain data and malformed inputs fail early', async()=>{
  const result=await runLab({scenario:{id:'custom',length:256,trace:[0,255,13]}})
  assert.equal(result[1].steps.length,3)
  await assert.rejects(runLab({scenario:'unknown'}),RangeError)
  for(const input of [{trace:[]},{trace:[5]},{trace:[1.5]},{trace:[NaN]},{latencyMs:-1},
    {dwellMs:1.5},{capacityKiB:-1},{length:0},{sizeKiB:0},{trace:new Array(2)}]){
    await assert.rejects(replay({...options,...input}))
  }
})

test('snapshot truncation never changes the underlying cache or budget',async()=>{
  const trace = [...Array.from({length:150},(_,i)=>i),0]
  const {stats,steps}=await replay({trace,length:150,strategy:'demand',sizeKiB:1})
  assert.equal(steps.at(-1).cache.length,128)
  assert.equal(steps.at(-1).cacheCount,150)
  assert.equal(steps.at(-1).cache[0],0)
  assert.equal(stats.hits,1)
  assert.equal(stats.peakKiB,150)
})
