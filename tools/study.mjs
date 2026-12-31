import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {tableCSV} from '../bench/suite.mjs'

// Reduce the per-step records to the four measurements the viewer displays.
// The generated module has no executable input and is reproducible offline.
export function compactStudy({controlsUnchanged,baselineVersion,traces,cases},version) {
  assert.ok(controlsUnchanged,'Reference strategies changed, holdout comparison unavailable')
  const sequence = new Map(traces.map(({id},i)=>[id,i]))
  const rows = cases.map(({traceId,profile:p,baseline,adaptive})=>{
    assert.ok(sequence.has(traceId))
    const metrics = [baseline,adaptive].flatMap(s=>[s.totalWaitMs,s.loads,s.wastedKiB,s.aborted])
    return [sequence.get(traceId),p.capacityKiB,p.latencyMs,p.dwellMs,...metrics]
  })
  const serialize = items=>'[\n'+items.map(item=>'  '+JSON.stringify(item)).join(',\n')+'\n]'
  return [
    '// Generated from the synthetic holdout by tools/build.mjs --refresh-docs.',
    'export const version = '+JSON.stringify(version),
    'export const baselineVersion = '+JSON.stringify(baselineVersion),
    'export const sessions = '+serialize(traces),
    '// Session index, KiB, load ms, dwell ms, then [wait ms, loads, unused KiB, aborts] for old and new.',
    'export const measurements = '+serialize(rows),''
  ].join('\n')
}

// Strict ordering and exact matches on both controls protect the comparison.
export async function comparePrevious(grid) {
  const reference=(await readFile(new URL('../bench/sweep-v0.1.0.csv',import.meta.url),'utf8')).replaceAll('\r\n','\n')
  assert.equal(createHash('sha256').update(reference).digest('hex'),
    'b035de483474b10a79fa15c781985a36b0f69fba30db8cf9a15855239ce0fc73')
  const before=reference.trimEnd().split('\n')
  const after=tableCSV(grid).trimEnd().split('\n')
  assert.equal(before.length,after.length)
  assert.equal(before[0],after[0])
  const keys = before[0].split(',')
  const pairs=[]
  for(let i=1;i<before.length;i++){
    const a=before[i].split(','), b=after[i].split(',')
    assert.deepEqual(a.slice(0,6),b.slice(0,6),'Grid inputs changed')
    if (a[1]==='adaptive') pairs.push([a,b])
    else assert.equal(before[i],after[i],'Control changed on line '+(i+1))
  }
  return ['totalWaitMs','loads','wastedKiB','aborted'].map(key=>{
    const j=keys.indexOf(key)
    const diff=pairs.map(([a,b])=>Number(b[j])-Number(a[j]))
    const total=i=>pairs.reduce((sum,p)=>sum+Number(p[i][j]),0)
    return [key,total(0),total(1),diff.filter(n=>n<0).length,diff.filter(n=>!n).length,diff.filter(n=>n>0).length]
  })
}
