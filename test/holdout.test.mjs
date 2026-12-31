import {test} from 'node:test'
import assert from 'node:assert/strict'
import {evaluate,holdoutInputs} from '../bench/holdout.mjs'
import {readFile} from 'node:fs/promises'

test('the fixed synthetic holdout has distinct, in-range sessions and balanced profiles',()=>{
  const {traces,profiles} = holdoutInputs()
  assert.deepEqual({traces,profiles},holdoutInputs())
  assert.equal(new Set(traces.map(t=>t.seed)).size,traces.length)
  assert.equal(new Set(traces.map(t=>JSON.stringify(t.trace))).size,traces.length)
  assert.equal(new Set(profiles.map(p=>JSON.stringify(p))).size,profiles.length)
  assert.equal(profiles.length,12)
  const byMode = Object.groupBy(traces,t=>t.mode)
  assert.equal(Object.keys(byMode).length,7)
  for (const group of Object.values(byMode)) assert.equal(group.length,8)
  for (const {trace,length} of traces) {
    assert.equal(trace.length,48)
    assert.ok(trace.every(i=>Number.isSafeInteger(i) && i>=0 && i<length))
  }
  const strides = byMode.stride.map(({trace})=>Math.max(...trace.slice(1).map((n,i)=>Math.abs(n-trace[i]))))
  assert.deepEqual(new Set(strides),new Set([2,3,4]))
})

test('holdout controls reproduce exactly and summary matches raw per-position histograms',async()=>{
  const {summary,groups,traces,cases,controlsUnchanged} = await evaluate()
  assert.ok(controlsUnchanged,'A control strategy changed. Check comparability before using historical results.')
  assert.equal(cases.length,traces.length*12)
  assert.equal(summary.caseCount,cases.length)
  const {version,baselineVersion,sessions,measurements}=await import('../lab/study-data.js')
  const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
  assert.equal(version,manifest.version)
  assert.equal(baselineVersion,'0.1.0')
  assert.equal(measurements.length,cases.length)
  for (const [i,[session,capacity,latency,dwell,...scores]] of measurements.entries()) {
    const {traceId,profile,adaptive,baseline}=cases[i]
    const trace=traces.find(t=>t.id===traceId)
    assert.deepEqual(sessions[session],trace)
    assert.deepEqual(profile,{capacityKiB:capacity,latencyMs:latency,dwellMs:dwell})
    assert.deepEqual(scores,[baseline,adaptive].flatMap(v=>[v.totalWaitMs,v.loads,v.wastedKiB,v.aborted]))
  }
  assert.equal(Object.values(groups).reduce((n,g)=>n+g.caseCount,0),cases.length)
  for (const [arm,total] of Object.entries(summary.totals)) {
    const waits = []
    let loads=0,aborted=0,wastedKiB=0
    for (const row of cases) {
      const sample = row[arm]
      loads += sample.loads
      aborted += sample.aborted
      wastedKiB += sample.wastedKiB
      for (const [ms,n] of Object.entries(sample.histogram)) {
        waits.push(...Array(n).fill(Number(ms)))
      }
    }
    waits.sort((a,b)=>a-b)
    assert.equal(waits.length,cases.length*48)
    assert.deepEqual(total,{
      loads,aborted,wastedKiB,requests:waits.length,totalWaitMs:waits.reduce((a,b)=>a+b,0),
      p95WaitMs:waits[Math.ceil(0.95*waits.length)-1]
    })
  }
  for (const [arm,metrics] of Object.entries(summary.paired)) {
    for (const [key,{less,equal,more}] of Object.entries(metrics)) {
      assert.equal(less+equal+more,cases.length)
      assert.equal(less,cases.filter(r=>r.adaptive[key]<r[arm][key]).length)
      assert.equal(more,cases.filter(r=>r.adaptive[key]>r[arm][key]).length)
    }
  }
})
