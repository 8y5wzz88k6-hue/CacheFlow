import {mkdir, writeFile, readFile} from 'node:fs/promises'
import {runSuite,sweep,tableCSV} from '../bench/suite.mjs'
import {writeLab} from './bundle.mjs'
import {markdown} from './report.mjs'
import {compactStudy,comparePrevious} from './study.mjs'
import {evaluate} from '../bench/holdout.mjs'

const out=new URL('../dist/',import.meta.url)
await mkdir(out,{recursive:true})
const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
const [reports,grid,study] = await Promise.all([runSuite(),sweep(),evaluate()])
const md=markdown(reports,grid,await comparePrevious(grid))
const packed=compactStudy(study,version)
const files = new Map([
  ['benchmark.csv',tableCSV(reports)],
  ['benchmark.json',JSON.stringify(reports,null,2)+'\n'],
  ['sweep.csv',tableCSV(grid)],
  ['holdout.json',JSON.stringify({version,...study})+'\n'],
  ['benchmarks.md',md]
])
for(const [name,contents] of files) await writeFile(new URL(name,out),contents)
for(const [path,value] of [['docs/benchmarks.md',md],['lab/study-data.js',packed]]) {
  const tracked = new URL('../'+path, import.meta.url)
  if(process.argv.includes('--refresh-docs')) await writeFile(tracked,value)
  if((await readFile(tracked,'utf8')).replaceAll('\r\n','\n') !== value) {
    throw new Error(path+' changed. Review dist/benchmarks.md and dist/holdout.json, then run node tools/build.mjs --refresh-docs to accept.')
  }
}
await writeLab()
console.log(study.summary.caseCount+' paired holdout cases verified against frozen controls.')
console.log(reports.length+' traces, '+grid.length+' parameter combinations, '+grid.length*3+' strategy runs. Reference report matched.')
