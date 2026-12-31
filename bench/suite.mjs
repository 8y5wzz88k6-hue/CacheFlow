import assert from 'node:assert/strict'
import { compare, scenarios } from '../lab/data.js'

import {defaults,decodeInput} from '../lab/input.js'
export {defaults,decodeInput}
export const capacities = [96,256,512]
export const delays = [20,80,200]
export const dwells = [20,120,400]

export function verifyReport(report) {
  const {parameters:p,scenario, runs} = report
  assert.deepEqual(runs.map(r=>r.id),['demand','fixed','adaptive'])
  for (const {stats:s,steps} of runs) {
    assert.equal(s.requests,scenario.trace.length)
    assert.deepEqual(steps.map(step=>step.position),scenario.trace)
    assert.equal(s.requests,s.hits+s.joined+s.misses)
    assert.equal(s.prefetched,s.useful+s.wasted)
    assert.equal(s.loads-s.aborted,s.misses+s.prefetched)
    assert.equal(s.totalWaitMs,steps.reduce((n,v)=>n+v.waitMs,0))
    assert.equal(s.elapsedMs,steps.at(-1).endMs)
    assert.equal(s.elapsedMs,s.totalWaitMs+p.dwellMs*s.requests)
    assert.ok(s.peakKiB<=p.capacityKiB)
    assert.ok(steps.every(step=>step.usedKiB<=s.peakKiB && step.waitMs<=p.latencyMs))
    assert.ok(s.transferredKiB>=s.wastedKiB)
  }
  return true
}

export async function runCase(input,parameters=defaults) {
  const scenario = typeof input === 'string' ? scenarios.find(s=>s.id===input) : input
  if (!scenario) throw new RangeError('Unknown scenario')
  const runs = await compare({scenario,...parameters})
  const report = {schemaVersion:1,scenario,parameters,chapterIndexBase:0,runs}
  verifyReport(report)
  return report
}

export async function runSuite(parameters=defaults, inputs=scenarios) {
  const result=[]
  for (const item of inputs) result.push(await runCase(item,parameters))
  return result
}

export async function sweep() {
  // Only retain totals in a parameter grid. Single runs expose full step data.
  const cases=[]
  for (const capacityKiB of capacities) for (const latencyMs of delays) for (const dwellMs of dwells) {
    for (const report of await runSuite({capacityKiB,latencyMs,dwellMs})) {
      cases.push({...report,runs:report.runs.map(({id,name,stats})=>({id,name,stats}))})
    }
  }
  return cases
}

export function tableCSV(reports) {
  const fields=Object.keys(reports[0].runs[0].stats)
  const rows=[['scenario','strategy','capacityKiB','latencyMs','dwellMs',...fields]]
  for (const {scenario,parameters:p,runs} of reports) {
    if (!/^[a-z]+$/.test(scenario.id)) throw new Error('Unsupported scenario ID')
    for (const {id,stats} of runs) rows.push([scenario.id,id,p.capacityKiB,p.latencyMs,p.dwellMs,...fields.map(key=>stats[key])])
  }
  return rows.map(row=>row.join(',')).join('\n')+'\n'
}

export function overview(reports) {
  return reports.flatMap(({scenario,runs})=>runs.map(({id,stats:s})=>({
    trace:scenario.id, strategy:id, waitMs:s.totalWaitMs, p95Ms:s.p95WaitMs,
    hit:(s.hitRate*100).toFixed(1)+'%', loads:s.loads, aborted:s.aborted, unused:s.wasted,
    unusedKiB:s.wastedKiB, peakKiB:s.peakKiB
  })))
}

export function paired(reports) {
  return ['loads','totalWaitMs','wastedKiB'].map(key=>{
    const counts={metric:key,less:0,equal:0,more:0}
    for (const {runs:[,fixed,adaptive]} of reports) {
      const diff=adaptive.stats[key]-fixed.stats[key]
      counts[diff<0?'less':diff>0?'more':'equal']++
    }
    return counts
  })
}
