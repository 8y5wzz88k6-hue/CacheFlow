import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bundle,sources} from '../tools/bundle.mjs'
import {serve} from '../tools/serve.mjs'
import {compare} from '../lab/data.js'
import {checkedDescription} from '../lab/study.js'

test('a study result distinguishes changed inputs, mismatched metrics and a good replay',()=>{
  const parameters={capacityKiB:112,latencyMs:190,dwellMs:25}
  const row={session:{id:'example'},parameters,after:[20,10,5,4]}
  const stats={totalWaitMs:20,loads:10,wastedKiB:5,aborted:4}
  assert.equal(checkedDescription(row,{...parameters},stats).mismatch,false)
  for(const key of Object.keys(stats)) {
    assert.equal(checkedDescription(row,parameters,{...stats,[key]:stats[key]+1}).mismatch,true)
  }
  for(const key of Object.keys(parameters)) {
    const result=checkedDescription(row,{...parameters,[key]:parameters[key]+1},stats)
    assert.equal(result.mismatch,undefined)
    assert.match(result.message,/参数已改动/)
  }
})

test('the offline file carries a closed module graph, all CSS and no remote scripts', async()=>{
  const html=await bundle()
  const {imports}=JSON.parse(html.match(/<script type="importmap">(.+?)<\/script>/)[1])
  assert.deepEqual(Object.keys(imports),sources.map(f=>'cf/'+f))
  assert.ok(html.includes('<style>'))
  assert.doesNotMatch(html,/<script[^>]* src=|<link rel="stylesheet"|<iframe/i)
  const reachable=new Set(['cf/lab/app.js'])
  for(const key of reachable){
    const url=imports[key]
    assert.match(url,/^data:text\/javascript;base64,/)
    const content=Buffer.from(url.split(',')[1],'base64').toString('utf8')
    for(const [,target] of content.matchAll(/^import .+ from ["'](.+)["']/gm)){
      assert.ok(imports[target],target)
      reachable.add(target)
    }
  }
  assert.equal(reachable.size,sources.length)
  assert.equal(await bundle(),html)
})

test('the development server serves the lab modules on loopback and nothing from local project state',async t=>{
  const server=await serve()
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const {port,address}=server.address()
  assert.equal(address,'127.0.0.1')
  const base='http://127.0.0.1:'+port
  const index=await fetch(base)
  assert.equal(index.url,base+'/lab/')
  assert.match(await index.text(),/CacheFlow/)
  for(const file of sources){
    const res=await fetch(base+'/'+file,{method:'HEAD'})
    assert.equal(res.status,200)
    assert.match(res.headers.get('content-type'),/javascript/)
    assert.equal(await res.text(),'')
  }
  assert.equal((await fetch(base+'/package.json')).status,404)
  assert.equal((await fetch(base+'/dist/benchmark.json')).status,404)
  assert.equal((await fetch(base+'/lab/app.js',{method:'POST'})).status,405)
})

test('browser MessageChannel and Node checkpoints preserve the same event order',async()=>{
  const settings={scenario:'mixed',latencyMs:100,dwellMs:15}
  const node=await compare(settings)
  const original=globalThis.setImmediate
  try{
    globalThis.setImmediate=undefined
    const web=await compare(settings)
    assert.deepEqual(web,node)
  }finally{
    globalThis.setImmediate=original
  }
})
