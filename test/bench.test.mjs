import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readFile,mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compare} from '../lab/data.js'
import {decodeInput,runCase,runSuite,tableCSV,defaults,verifyReport} from '../bench/suite.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const run = args => spawnSync(process.execPath,['bench/run.mjs',...args],{cwd:root,encoding:'utf8'})

test('trace-only export round trips ten thousand positions without retaining heavy step data',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cacheflow-test-'))
  const file=join(dir,'trace.json')
  t.after(async()=>{await unlink(file); await rmdir(dir)})
  const trace=Array.from({length:10000},(_,i)=>999999-i)
  await writeFile(file,JSON.stringify({chapterIndexBase:0,scenario:{length:1000000,trace},runs:[{score:777}]}))
  const compact=run(['--input',file,'--trace-only'])
  assert.equal(compact.status,0,compact.stderr)
  assert.ok(Buffer.byteLength(compact.stdout)<100_000)
  const input=JSON.parse(compact.stdout)
  assert.equal(input.runs,undefined)
  assert.deepEqual(decodeInput(compact.stdout).scenario.trace,trace)
  await writeFile(file,compact.stdout)
  const second=run(['--input',file,'--trace-only'])
  assert.equal(second.status,0,second.stderr)
  assert.equal(second.stdout,compact.stdout)
  const example=run(['--scenario','mixed','--latency','103','--trace-only'])
  assert.equal(example.status,0,example.stderr)
  assert.equal(decodeInput(example.stdout).parameters.latencyMs,103)
  for(const extra of [[],['--sweep'],['--scenario','mixed','--json'],['--scenario','mixed','--csv']]){
    assert.equal(run(['--trace-only',...extra]).status,1)
  }
})

test('the browser export, command line and library reproduce identical timing and cache results',async()=>{
  const report = await runCase('mixed',defaults)
  assert.deepEqual(report.runs,await compare())
  assert.equal(verifyReport(report),true)
  const raw = JSON.stringify({...report,runs:[{stats:{hits:999}}]})
  const {scenario,parameters}=decodeInput(raw)
  assert.deepEqual((await runCase(scenario,parameters)).runs,report.runs)
  const cli=run(['--scenario','mixed','--json'])
  assert.equal(cli.status,0,cli.stderr)
  assert.deepEqual(JSON.parse(cli.stdout),report)
  const sample = run(['--input','examples/trace.json','--json'])
  assert.equal(sample.status,0,sample.stderr)
  assert.deepEqual(JSON.parse(sample.stdout).scenario.trace,
    JSON.parse(await readFile(new URL('../examples/trace.json',import.meta.url),'utf8')).scenario.trace)
})

test('benchmark rejects inconsistent accounting, wrong index base and unknown parameters',async()=>{
  const report=await runCase('mixed',defaults)
  report.runs[0].stats.totalWaitMs++
  assert.throws(()=>verifyReport(report))
  const json=change=>JSON.stringify({...report,...change})
  assert.throws(()=>decodeInput(json({chapterIndexBase:1})))
  assert.throws(()=>decodeInput(json({schemaVersion:2})))
  assert.throws(()=>decodeInput(json({parameters:{foo:1}})))
  assert.throws(()=>decodeInput(json({scenario:{}})))
  for (const args of [['--capacity','NaN'],['--bogus'],['--scenario','none'],['--csv','--json'],
    ['--sweep','--latency','20'],['--input','examples/trace.json','--scenario','mixed']]) {
    assert.equal(run(args).status,1,args.join(' '))
  }
})

test('trace import validates numeric inputs, ignores untrusted labels and bounds the workload',()=>{
  const base = {chapterIndexBase:0,scenario:{length:2,trace:[0,1],name:'=bad',id:'not-a-preset'}}
  const read = change=>decodeInput('\uFEFF'+JSON.stringify({...base,...change}))
  assert.deepEqual(read({}),{scenario:{id:'custom',name:'自定义',length:2,trace:[0,1]},parameters:defaults})
  for (const trace of [[],[0,2],[-1,0],[0.5],['0'],[null],Array(10_001).fill(0)]) {
    assert.throws(()=>read({scenario:{length:2,trace}}))
  }
  for (const parameters of [null,[],{capacityKiB:0},{latencyMs:60_001},{dwellMs:-1},{latencyMs:'80'},{constructor:1}]) {
    assert.throws(()=>read({parameters}))
  }
  assert.equal(read({parameters:{dwellMs:0}}).parameters.dwellMs,0)
})

test('every default scenario exports three complete CSV rows with stable ordering',async()=>{
  const suite=await runSuite()
  const lines=tableCSV(suite).trimEnd().split('\n')
  assert.equal(lines.length,19)
  for (const line of lines)assert.equal(line.split(',').length,lines[0].split(',').length)
  for(const [i,key] of ['demand','fixed','adaptive'].entries())assert.match(lines[i+1],new RegExp('^mixed,'+key+','))
})
