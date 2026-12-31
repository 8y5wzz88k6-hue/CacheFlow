import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {compare} from '../src/replay.js'

const modes = ['forward','backward','turnback','directory','revisit','stride','mixed']
const arms = ['demand','fixed','baseline','adaptive']
const metrics = ['totalWaitMs','loads','wastedKiB','p95WaitMs','aborted']
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')

// A session is independent of both the policy and the hardware profile.
// Use the high bits of a 32-bit LCG, avoiding Math.random and wall time.
function session(mode, sample) {
  const seed = Number.parseInt(hash([0x20261231,mode,sample]).slice(0,8),16)
  let state = seed
  const draw = n => {
    state = (Math.imul(1664525,state) + 1013904223) >>> 0
    return Math.floor(n*state/0x100000000)
  }
  const length = 288
  const direction = sample%2 ? -1 : 1
  const stride = 2 + sample%3
  const anchors = [30+draw(60),180+draw(60)]
  const trace = []
  const walk = (at,count,delta) => {
    for (let j=0;j<count;j++) trace.push(at+j*delta)
  }
  const seek = () => {
    let at
    do { at=24+draw(240) } while (trace.length && Math.abs(at-trace.at(-1)) < 8)
    return at
  }
  if (mode==='forward' || mode==='backward' || mode==='stride') {
    const delta = mode==='forward' ? 1 : mode==='backward' ? -1 : direction
    let at = delta>0 ? draw(80) : length-1-draw(80)
    while (trace.length < 48) {
      trace.push(at)
      at += delta * (mode==='stride' ? (draw(5) ? stride : 1) : (draw(10) ? 1 : 0))
    }
  } else {
    let at = 60+draw(168)
    let mark = 0
    while (trace.length < 48) {
      if (mode==='turnback') {
        walk(at,4+draw(5),direction)
        walk(trace.at(-1)-direction,1+draw(3),-direction)
        at = trace.at(-1)+direction
      } else if (mode==='directory') {
        walk(seek(),1+draw(3),draw(2) ? 1 : -1)
      } else if (mode==='revisit') {
        const count = 3+draw(7)
        for (let k=0;k<count;k++) trace.push(anchors[mark]+draw(5)-2)
        mark = 1-mark
      } else {
        const sign = draw(3) ? 1 : -1
        walk(seek(),3+draw(10),sign)
        walk(trace.at(-1),1+draw(5),-sign)
        walk(trace.at(-1)+sign,1+draw(5),sign)
      }
    }
  }
  return {id:mode+'-'+sample,mode,seed,length,trace:trace.slice(0,48)}
}

export function holdoutInputs() {
  const traces = modes.flatMap(mode=>Array.from({length:8},(_,i)=>session(mode,i)))
  const profiles = []
  for (const capacityKiB of [112,352]) for (const latencyMs of [45,190]) for (const dwellMs of [25,110,530]) {
    profiles.push({capacityKiB,latencyMs,dwellMs})
  }
  return {traces,profiles}
}

// Histograms make the pooled nearest-rank P95 exactly recoverable. Averaging
// individual P95 values would give a different and less informative quantity.
function combine(records) {
  let loads=0, wastedKiB=0, aborted=0, totalWaitMs=0, requests=0
  const histogram = {}
  for (const record of records) {
    loads += record.loads
    wastedKiB += record.wastedKiB
    aborted += record.aborted
    for (const [ms,count] of Object.entries(record.histogram)) {
      requests += count
      totalWaitMs += Number(ms)*count
      histogram[ms] = (histogram[ms] ?? 0)+count
    }
  }
  let rank = Math.ceil(requests*0.95)
  const p95WaitMs = Object.keys(histogram).map(Number).sort((a,b)=>a-b).find(t=>(rank-=histogram[t])<=0)
  return {requests,totalWaitMs,loads,wastedKiB,p95WaitMs,aborted}
}

function record(run, trace, profile) {
  const {steps,stats} = run
  assert.equal(steps.length,trace.length)
  assert.ok(stats.peakKiB<=profile.capacityKiB)
  const histogram = {}
  for (const [i,step] of steps.entries()) {
    assert.equal(step.position,trace[i])
    assert.ok(Number.isSafeInteger(step.waitMs) && step.waitMs>=0 && step.waitMs<=profile.latencyMs)
    histogram[step.waitMs] = (histogram[step.waitMs] ?? 0)+1
  }
  const sample = {loads:stats.loads,wastedKiB:stats.wastedKiB,aborted:stats.aborted,histogram}
  for (const [key,value] of Object.entries(combine([sample]))) assert.equal(stats[key],value,key)
  return sample
}

async function collect(run, inputs) {
  const rows = []
  for (const {id,mode,length,trace} of inputs.traces) for (const profile of inputs.profiles) {
    const results = await run({length,trace,...profile})
    assert.deepEqual(results.map(r=>r.id),['demand','fixed','adaptive'])
    const row = {traceId:id,mode,profile}
    for (const result of results) row[result.id]=record(result,trace,profile)
    rows.push(row)
  }
  return rows
}

const controlHash = rows => hash(rows.map(r=>[r.demand,r.fixed]))
async function fingerprint(root) {
  const sources = []
  for (const file of ['engine','policy','cache','pool','replay']) {
    sources.push((await readFile(join(root,'src',file+'.js'),'utf8')).replaceAll('\r\n','\n'))
  }
  return hash(sources)
}

async function frozen(inputs) {
  const json = await readFile(new URL('./holdout-baseline.json',import.meta.url),'utf8')
  const baseline = JSON.parse(json)
  assert.equal(hash(baseline),'75440989d1b7cb5b265b6326f681d41a5f46cdb489d5a2d0dcbe048f86deb348',
    'Frozen v0.1.0 holdout scores changed')
  assert.equal(hash(inputs),baseline.inputsSha256,'Frozen holdout inputs changed')
  return baseline
}

// Only accept the original replay implementation and its four transitive modules.
async function verifyBaseline(directory) {
  const inputs = holdoutInputs()
  const baseline = await frozen(inputs)
  const root = resolve(directory)
  assert.equal(await fingerprint(root),baseline.sourceSha256,'Expected the original 0.1.0 source tree')
  const old = await import(pathToFileURL(join(root,'src','replay.js')).href)
  const rows = await collect(old.compare,inputs)
  assert.equal(controlHash(rows),baseline.controlsSha256,'Control results differ from v0.1.0')
  assert.deepEqual(rows.map(r=>r.adaptive),baseline.adaptive)
  console.log('Verified v0.1.0 historical source, inputs, controls and '+rows.length+' adaptive records.')
}

function summarize(rows) {
  const totals = Object.fromEntries(arms.map(arm=>[arm,combine(rows.map(r=>r[arm]))]))
  const paired = {}
  for (const arm of ['baseline','fixed','demand']) {
    paired[arm] = {}
    for (const metric of metrics) {
      const counts = {less:0,equal:0,more:0}
      for (const row of rows) {
        const delta = row.adaptive[metric]-row[arm][metric]
        counts[delta<0?'less':delta>0?'more':'equal']++
      }
      paired[arm][metric] = counts
    }
  }
  return {caseCount:rows.length,totals,paired}
}

export async function evaluate() {
  const inputs = holdoutInputs()
  const baseline = await frozen(inputs)
  const sourceSha256 = await fingerprint(fileURLToPath(new URL('../',import.meta.url)))
  const rows = await collect(compare,inputs)
  const controlsUnchanged = controlHash(rows)===baseline.controlsSha256
  assert.equal(rows.length,baseline.adaptive.length)
  for (const [i,row] of rows.entries()) {
    row.baseline = baseline.adaptive[i]
    for (const arm of arms) Object.assign(row[arm],combine([row[arm]]))
  }
  const groups = Object.fromEntries(modes.map(mode=>[mode,summarize(rows.filter(r=>r.mode===mode))]))
  return {
    schemaVersion:1,sourceSha256,baselineVersion:baseline.version,baselineSourceSha256:baseline.sourceSha256,
    inputsSha256:baseline.inputsSha256,controlsUnchanged,
    summary:summarize(rows),groups,traces:inputs.traces,cases:rows
  }
}

async function main(args) {
  if (args.length===2 && args[0]==='--verify-baseline') return verifyBaseline(args[1])
  const usage = 'node bench/holdout.mjs [--json | --verify-baseline <v0.1.0-root>]'
  if (args.length===1 && args[0]==='--help') return console.log(usage)
  if (args.length>1 || (args.length && args[0]!=='--json')) throw new Error(usage)
  const report = await evaluate()
  if (args.length) return console.log(JSON.stringify(report))
  console.log('Synthetic holdout · '+report.traces.length+' sessions · '+report.summary.caseCount+
    ' cases per strategy · baseline v'+report.baselineVersion)
  console.log('Demand and fixed metrics identical to the frozen controls: '+report.controlsUnchanged)
  console.table(report.summary.totals)
  for (const arm of ['baseline','fixed']) {
    console.log('adaptive vs '+arm+' · paired case counts')
    console.table(report.summary.paired[arm])
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error=>{
    console.error(error)
    process.exitCode = 1
  })
}
