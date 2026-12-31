import { parseArgs } from 'node:util'
import { readFile, stat } from 'node:fs/promises'
import {decodeInput, defaults, overview, paired, runSuite, sweep, tableCSV} from './suite.mjs'
import {scenarios} from '../lab/data.js'

const help = `CacheFlow trace replay · chapter indices start at 0
node bench/run.mjs [--scenario mixed|sequential|jumps|reverse|reread|scatter]
                   [--capacity KiB] [--latency ms] [--dwell ms] [--json | --csv | --trace-only]
node bench/run.mjs --input examples/trace.json [--json | --csv | --trace-only]
node bench/run.mjs --sweep [--json | --csv]
Use --trace-only for a compact, replayable JSON input without stored results.
No flags compares all six traces. File mode ignores any saved results and executes the trace again.`

async function main() {
  const options = Object.fromEntries(['scenario','input','capacity','latency','dwell'].map(k=>[k,{type:'string'}]))
  for (const k of ['help','json','csv','sweep','trace-only']) options[k]={type:'boolean'}
  const {values:v}=parseArgs({options,allowPositionals:false,strict:true})
  if (v.help) return console.log(help)
  const compact=v['trace-only']
  if ([v.csv,v.json,compact].filter(Boolean).length>1) throw new Error('Choose --csv, --json or --trace-only')
  if (compact && v.input===undefined && v.scenario===undefined) throw new Error('Choose one --input or --scenario for --trace-only')
  const tuned = ['capacity','latency','dwell'].some(k=>v[k]!==undefined)
  const exclusive = [v.sweep, v.input !== undefined, v.scenario !== undefined || tuned].filter(Boolean).length
  if (exclusive>1) throw new Error('Use --input, --sweep or scenario options separately')
  let results
  const outputInput = (scenario,parameters) => {
    const input={schemaVersion:1,chapterIndexBase:0,scenario:{length:scenario.length,trace:scenario.trace},parameters}
    const serialized=JSON.stringify(input)
    decodeInput(serialized)
    process.stdout.write(serialized+'\n')
  }
  if (v.sweep) results=await sweep()
  else if (v.input !== undefined) {
    const info = await stat(v.input)
    if (!info.isFile() || info.size>8*1024*1024) throw new RangeError('Expected a JSON file up to 8 MiB')
    const {scenario,parameters}=decodeInput(await readFile(v.input,'utf8'))
    if (compact) return outputInput(scenario,parameters)
    results=await runSuite(parameters,[scenario])
  } else {
    const p={...defaults}
    for (const [option,field] of [['capacity','capacityKiB'],['latency','latencyMs'],['dwell','dwellMs']]) {
      if (v[option] === undefined) continue
      if (!/^\d+$/.test(v[option])) throw new RangeError('Expected an integer for --'+option)
      p[field]=Number(v[option])
    }
    if (compact) {
      const scenario=scenarios.find(s=>s.id===v.scenario)
      if (!scenario) throw new RangeError('Unknown scenario')
      return outputInput(scenario,p)
    }
    results=await runSuite(p,v.scenario===undefined?undefined:[v.scenario])
  }
  if (v.json) process.stdout.write(JSON.stringify(results.length===1?results[0]:results,null,2)+'\n')
  else if (v.csv) process.stdout.write(tableCSV(results))
  else if (v.sweep) {
    console.log(results.length+' paired cases · CacheFlow compared with fixed two-way prefetch')
    console.table(paired(results))
  } else {
    const {capacityKiB,latencyMs,dwellMs}=results[0].parameters
    console.log('Virtual clock · '+capacityKiB+' KiB · '+latencyMs+' ms/load · '+dwellMs+' ms dwell')
    console.table(overview(results))
  }
}

main().catch(error=>{
  console.error('CacheFlow: '+error.message)
  process.exitCode=1
})
