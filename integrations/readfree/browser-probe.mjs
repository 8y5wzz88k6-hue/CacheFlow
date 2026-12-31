// Optional browser benchmark. Only the in-memory read-only snapshots are served.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {adapt} from './adapt.mjs'
import {exerciseReader} from './browser-fixture.js'
import {readSnapshot,revision} from './snapshot.mjs'

const scenarios = {
  sequential:{trace:[0,1,2,3,4,5,6,7]},
  jumps:{trace:[0,10,20,30,40]},
  resume:{trace:[0,10,20,21,22,23,24,25]},
  reverseResume:{trace:[0,10,20,19,18,17,16,15]},
  scrollResume:{trace:[0,10,20,21,22,23,24,25],scroll:true}
}
const variants = ['original','initial','adapted']
const orders = [[0,1,2],[1,2,0],[2,0,1],[2,1,0],[1,0,2],[0,2,1]]
const orderFor = round => orders[(round-1)%orders.length].map(i=>variants[i])
const settings = {latencyMs:48,dwellMs:110,viewport:{width:1280,height:800}}
const origin = 'https://readfree.invalid'
const require = createRequire(import.meta.url)

// Pin the 8 changed runtime files from the initial Windows preview. This
// protects against silently moving the reference when editing the adapter.
const initialSha256 = 'ba4b8a6b4f39c8c69d07f2a7da18feeb75267b0a04ae2e29ba707ba7c4574a39'
function fingerprint(files) {
  const hash = createHash('sha256')
  for (const path of [...files.keys()].sort()) hash.update(path+'\0').update(files.get(path)).update('\0')
  return hash.digest('hex')
}

function snapshotsFor(files) {
  const initial = adapt(files,{buttonIntent:false})
  const runtime = new Map([...initial].filter(([name,data])=>
    name!=='tools/package.ps1' && files.get(name)!==data))
  assert.equal(runtime.size,8)
  assert.equal(fingerprint(runtime),initialSha256,'Original CacheFlow integration drifted')
  const adapted = adapt(files)
  assert.ok(['web/reader.js','web/continuous.js','web/cacheflow-viewport.js'].some(
    path=>!adapted.get(path).equals(initial.get(path))),'Missing input intent patch')
  return {original:files,initial,adapted}
}

function summarize(runs,rounds) {
  assert.ok([6,12].includes(rounds))
  assert.equal(runs.length,Object.keys(scenarios).length*variants.length*rounds)
  for (let round=1;round<=rounds;round++) {
    for (const name of Object.keys(scenarios)) {
      const observed = runs.filter(r=>r.round===round && r.name===name).map(r=>r.variant)
      assert.deepEqual(observed,orderFor(round),'Order was not counterbalanced')
    }
  }
  const rows = []
  for (const [name,{trace}] of Object.entries(scenarios)) {
    for (const variant of variants) {
      const records = runs.filter(r=>r.name===name && r.variant===variant)
      assert.deepEqual(records.map(r=>r.round),Array.from({length:rounds},(_,i)=>i+1))
      const {calls,mounted,geometry} = records[0]
      const waits = records.flatMap(r=>r.waits).sort((a,b)=>a-b)
      const rank = p=>waits[Math.ceil(p*waits.length)-1]
      for (const record of records) {
        assert.equal(record.waits.length,trace.length)
        assert.ok(record.waits.every(w=>Number.isFinite(w) && w>=0))
        assert.deepEqual(record.geometry,geometry)
        assert.deepEqual(record.calls,calls,'Load order varied between settled repetitions')
        assert.deepEqual(record.mounted,mounted,'Chapter reuse varied between settled repetitions')
        assert.ok(record.peakArticles>=1 && record.peakArticles<=3)
        assert.ok(record.calls.every(n=>Number.isInteger(n) && n>=0 && n<50))
        assert.ok(trace.every(n=>record.calls.includes(n)))
        assert.ok(record.mounted.every((i,k,list)=>Number.isInteger(i) &&
          i>0 && i<trace.length && (k===0 || i>list[k-1])))
        assert.ok(geometry.viewPx>0 && geometry.chapterPx>1.25*geometry.viewPx &&
          geometry.chapterPx<3*geometry.viewPx)
      }
      const meanTotalMs = Math.round(10*waits.reduce((a,b)=>a+b,0)/rounds)/10
      rows.push({name,variant,visits:trace.length,calls:calls.length,
        unvisited:calls.filter(n=>!trace.includes(n)).length,alreadyMounted:mounted.length,
        samples:waits.length,p50Ms:rank(.50),p95Ms:rank(.95),meanTotalMs})
    }
  }
  const pick = (name,variant)=>rows.find(r=>r.name===name && r.variant===variant)
  assert.equal(pick('sequential','original').calls,pick('sequential','adapted').calls)
  assert.ok(pick('jumps','adapted').calls<pick('jumps','original').calls)
  assert.equal(pick('jumps','adapted').calls,pick('jumps','initial').calls)
  for (const name of ['resume','reverseResume']) {
    const current = pick(name,'adapted'), previous = pick(name,'initial')
    assert.ok(current.alreadyMounted>previous.alreadyMounted,'Button intent did not recover '+name)
    assert.ok(current.calls<=previous.calls,'Button intent added loads in '+name)
  }
  assert.equal(pick('scrollResume','adapted').alreadyMounted,
    pick('scrollResume','original').alreadyMounted,'Navigation after scrolling lost a chapter')
  for (const r of runs) assert.deepEqual(r.geometry,runs[0].geometry)
  return rows
}

async function runWithTimeout(page,args) {
  let timer
  const timeout = new Promise((_,reject)=>{
    timer = setTimeout(()=>reject(new Error('Browser did not finish '+args.variant+' '+args.trace)),30_000)
  })
  try {
    return await Promise.race([page.evaluate(exerciseReader,args),timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function measure(files,rounds) {
  const {chromium} = require('playwright')
  const snapshots = snapshotsFor(files)
  const channel = process.env.CF_BROWSER || undefined
  const browser = await chromium.launch({channel,headless:true})
  try {
    const page = await browser.newPage({offline:true,serviceWorkers:'block',viewport:settings.viewport})
    const errors = []
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',entry=>{ if (entry.type()==='error') errors.push(entry.text()) })
    const links = files.get('web/index.html').toString('utf8').match(/<link rel="stylesheet" href="[-a-z]+\.css">/g)
    assert.ok(links?.includes('<link rel="stylesheet" href="reader.css">'))
    const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="icon" href="data:,">'+
      links.join('\n')+'<main></main></html>'
    const modules = new Map()
    await page.route('**/*',route=>{
      const url = new URL(route.request().url())
      if (url.origin===origin && !url.search) {
        if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
        const script = /^\/(original|initial|adapted)\/([a-z-]+\.js)$/.exec(url.pathname)
        const style = /^\/([a-z-]+\.css)$/.exec(url.pathname)
        const file = script ? snapshots[script[1]].get('web/'+script[2]) :
          style && files.get('web/'+style[1])
        if (file) {
          modules.set(url.pathname,file)
          return route.fulfill({contentType:(script?'text/javascript':'text/css')+'; charset=utf-8',body:file})
        }
      }
      errors.push('Unlisted resource: '+url.origin+url.pathname)
      return route.abort()
    })
    await page.goto(origin)
    const runs = []
    // Exclude one full warm-up. Each block of 6 measured rounds uses every
    // permutation of the three variants once per trace.
    for (let round=0;round<=rounds;round++) {
      for (const [name,scenario] of Object.entries(scenarios)) {
        for (const variant of round ? orderFor(round) : variants) {
          const run = await runWithTimeout(page,{variant,...scenario,...settings})
          assert.deepEqual(errors,[])
          if (round) runs.push({round,name,variant,...run})
        }
      }
    }
    await page.close()
    assert.deepEqual(errors,[])
    for (const path of ['/original/reader.js','/initial/reader.js','/adapted/reader.js','/adapted/cacheflow-policy.js',
      '/adapted/cacheflow-viewport.js','/reader.css']) assert.ok(modules.has(path),'Missing '+path)
    return {dateUTC:new Date().toISOString(),revision,initialSha256,modulesSha256:fingerprint(modules),
      runtime:{browser:channel||'chromium',version:browser.version(),os:process.platform,
        arch:process.arch,node:process.version,playwright:require('playwright/package.json').version},
      ...settings,rounds,warmups:1,scenarios,summary:summarize(runs,rounds),runs}
  } finally {
    await browser.close()
  }
}

const usage = 'node integrations/readfree/browser-probe.mjs [path/to/ReadFree-public] [--rounds 6|12] [--json] | --verify-report'
const {values,positionals} = parseArgs({allowPositionals:true,options:{
  rounds:{type:'string'},json:{type:'boolean'},help:{type:'boolean'},'verify-report':{type:'boolean'}
}})
if (values.help) {
  console.log(usage)
} else if (values['verify-report']) {
  if (positionals.length || values.json || values.rounds!==undefined) throw new Error(usage)
  const report = JSON.parse(readFileSync(new URL('./browser-results.json',import.meta.url),'utf8'))
  assert.equal(report.revision,revision)
  assert.equal(report.initialSha256,initialSha256)
  assert.equal(report.warmups,1)
  for (const [key,value] of Object.entries({...settings,scenarios})) assert.deepEqual(report[key],value)
  assert.deepEqual(report.summary,summarize(report.runs,report.rounds))
  console.log('ReadFree browser report checks passed: '+report.runs.length+' measured sessions.')
} else {
  const rounds = Number(values.rounds??6)
  if (positionals.length>1 || ![6,12].includes(rounds)) throw new Error(usage)
  const repo = positionals.length ? resolve(positionals[0]) : fileURLToPath(new URL('../../../ReadFree-public',import.meta.url))
  const results = await measure(readSnapshot(repo),rounds)
  if (values.json) console.log(JSON.stringify(results,null,2))
  else {
    console.log('Headless browser · '+results.runtime.version+' · '+rounds+' balanced rounds after one warm-up')
    console.table(results.summary)
  }
}
