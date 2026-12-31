// Copied into a clean temporary npm project by tools/package.mjs. Resolve
// through package exports, never through the source tree's self-reference.
import assert from 'node:assert/strict'
import {readFileSync, realpathSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {CacheFlow} from 'cacheflow-read-ahead'
import {compare, loadFrontier} from 'cacheflow-read-ahead/replay'

const pkg = 'cacheflow-read-ahead'
const installed = join(process.cwd(),'node_modules',pkg)
for (const [spec,file] of [[pkg,'index.js'],[pkg+'/replay','replay.js']]) {
  const resolved = fileURLToPath(import.meta.resolve(spec))
  assert.equal(realpathSync(resolved),realpathSync(join(installed,'src',file)))
}
const manifest = JSON.parse(readFileSync(join(installed,'package.json'),'utf8'))
assert.equal(manifest.version,process.argv[2])
assert.equal(manifest.scripts,undefined)
assert.equal(manifest.private,true)

const chapters = ['海风','夜航','灯塔']
const stream = new CacheFlow({length:chapters.length,capacityBytes:1024,load:index=>chapters[index]})
try {
  assert.equal(await stream.read(0),'海风')
  await stream.idle()
  assert.equal(await stream.read(1),'夜航')
  assert.equal(stream.stats().hits,1)
} finally {
  stream.close()
  await stream.idle()
}
const results = await compare({length:3,trace:[0,1,2]})
assert.deepEqual(results.map(x=>x.id).sort(),['adaptive','demand','fixed'])
assert.deepEqual(loadFrontier(results),[{loads:3,waitMs:80,strategies:['fixed','adaptive']}])
console.log('Offline consumer passed: both package exports, cache hit and trace replay.')
