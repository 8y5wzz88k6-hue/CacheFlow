// Offline packaging from a fixed list. Neither the user's Git index nor the
// contents of a sibling reader, local profiles, and unrelated dist files enter it.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, writeFileSync
} from 'node:fs'
import {dirname, join, posix} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {sources} from './bundle.mjs'

const root = realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const manifest = JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
assert.match(manifest.version,/^\d+\.\d+\.\d+$/)
assert.equal(manifest.name,'cacheflow-read-ahead')
if (!process.env.npm_execpath) throw new Error('Use npm run package:local')
const group = (directory,names) => names.split(' ').map(name=>directory+'/'+name)
const files = [
  '.editorconfig','.gitattributes','.github/workflows/ci.yml','.gitignore',
  'README.md','README.en.md','Start-Lab.cmd','package.json',
  ...sources, 'src/index.js','src/index.d.ts','src/replay.d.ts','lab/index.html','lab/lab.css',
  ...group('bench','run.mjs suite.mjs holdout.mjs holdout-baseline.json sweep-v0.1.0.csv'),
  ...group('docs','benchmarks.md design.md lab.png study.png holdout-method.md library.md request-pool.zh-CN.md'),
  ...group('examples','reader.mjs trace.json'),
  ...group('integrations/readfree','.gitignore README.md adapt.mjs reader-probe.mjs server-probe.mjs snapshot.mjs subscription.mjs verify.mjs viewport.js'),
  ...group('integrations/readfree','browser-probe.mjs browser-fixture.js browser-results.json browser-report.md'),
  ...group('test','adaptive.test.mjs bench.test.mjs cache.test.mjs consumer.mjs edgecases.test.mjs engine.test.mjs holdout.test.mjs lab.test.mjs policy.test.mjs pool.test.mjs readfree.test.mjs replay.test.mjs tsconfig.json types.mts'),
  ...group('tools','build.mjs bundle.mjs check-ui.mjs package.mjs report.mjs serve.mjs study.mjs'),
  ...group('dist','CacheFlow-Lab.html benchmark.csv benchmark.json benchmarks.md sweep.csv holdout.json')
]
assert.equal(new Set(files).size,files.length)

// Resolve relative Markdown links against each archive's own contents.
function checkDocs(base,paths) {
  const members = new Set(paths)
  for(const file of paths.filter(f=>f.endsWith('.md'))) {
    const doc = readFileSync(join(base,file),'utf8')
    for(const [,href] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
      if(/^(https?:|mailto:|#)/i.test(href)) continue
      const local = posix.join(posix.dirname(file),href.split('#')[0])
      assert.ok(members.has(local),file+' links to missing archive member '+local)
    }
  }
}
const out = join(root,'dist'), scratch = join(root,'.tmp')
mkdirSync(scratch,{recursive:true})
for (const path of [out,scratch]) assert.equal(realpathSync(path),path)
const work = mkdtempSync(join(scratch,'pack-'))
const source = join(work,'CacheFlow')
const sha = file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const git = (...args)=>execFileSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:gitEnv}).trim()
const gitEnv = {...process.env,TZ:'UTC'}
for (const key of Object.keys(gitEnv)) if (key.startsWith('GIT_')) delete gitEnv[key]
try {
  for (const file of files) {
    assert.ok(!file.split('/').includes('..') && /^[\w./-]+$/.test(file))
    const from = join(root,file), to = join(source,file)
    assert.ok(lstatSync(from).isFile() && realpathSync(from)===from,'Expected regular file '+file)
    mkdirSync(dirname(to),{recursive:true})
    copyFileSync(from,to)
  }
  checkDocs(source,files)
  const zip = 'CacheFlow-'+manifest.version+'.zip'
  git('init','--quiet','--template=','--initial-branch=main')
  git('-c','core.safecrlf=false','add','--force','--',...files)
  git('diff','--cached','--check')
  const tree = git('write-tree')
  assert.deepEqual(git('ls-tree','-r','--name-only',tree).split(/\r?\n/).sort(),[...files].sort())
  // Use a fixed timestamp so a second build does not depend on wall time.
  git('archive','--format=zip','--prefix=CacheFlow/','--mtime=2026-12-31T00:00:00Z',
      '--output='+join(work,zip),tree)

  // The ZIP keeps the repository as-is. The tarball gets a standalone guide
  // and no scripts referring to repository-only tooling.
  const library = join(work,'library')
  const expected = files.filter(f=>/^(src\/|examples\/|docs\/request-pool\.zh-CN\.md$|README\.md$|package\.json$)/.test(f))
  for(const file of expected) {
    const dest = join(library,file)
    mkdirSync(dirname(dest),{recursive:true})
    if(file==='package.json') {
      const {scripts,...metadata} = manifest
      writeFileSync(dest,JSON.stringify(metadata,null,2)+'\n')
    } else {
      copyFileSync(join(source,file==='README.md'?'docs/library.md':file),dest)
    }
  }
  checkDocs(library,expected)
  const [pkg] = JSON.parse(execFileSync(process.execPath,[
    process.env.npm_execpath,'pack','--offline','--ignore-scripts','--json','--pack-destination',work
  ],{cwd:library,encoding:'utf8',env:{...gitEnv,npm_config_update_notifier:'false'}}))
  assert.equal(pkg.filename,manifest.name+'-'+manifest.version+'.tgz')
  assert.deepEqual(pkg.files.map(f=>f.path).sort(),expected.sort())
  const consumer = join(work,'consumer')
  mkdirSync(consumer)
  writeFileSync(join(consumer,'package.json'),'{"name":"cacheflow-consumer","private":true,"type":"module"}\n')
  copyFileSync(join(source,'test/consumer.mjs'),join(consumer,'check.mjs'))
  const runOptions = {cwd:consumer,stdio:'inherit',env:{...gitEnv,npm_config_update_notifier:'false'}}
  execFileSync(process.execPath,[
    process.env.npm_execpath,'install','--offline','--no-save','--no-audit','--no-fund','--ignore-scripts',
    '--package-lock=false','--prefix',consumer,'--cache',join(work,'npm-cache'),join(work,pkg.filename)
  ],runOptions)
  execFileSync(process.execPath,['check.mjs',manifest.version],runOptions)
  for (const name of [zip,pkg.filename]) copyFileSync(join(work,name),join(out,name))
  const artifacts = [zip,pkg.filename,'CacheFlow-Lab.html']
  const preview = 'ReadFree-CacheFlow-'+manifest.version+'-preview-win-x64.zip'
  if (lstatSync(join(out,preview),{throwIfNoEntry:false})?.isFile()) artifacts.push(preview)
  const checksums = artifacts.map(name=>sha(join(out,name))+'  '+name)
  writeFileSync(join(out,'SHA256SUMS.txt'),checksums.join('\n')+'\n')
  console.log('Source ZIP: '+files.length+' files. Library: '+pkg.files.length+' files.')
  console.log(checksums.join('\n'))
} finally {
  if (realpathSync(work)!==work || dirname(work)!==scratch) throw new Error('Unexpected staging path')
  rmSync(work,{recursive:true,maxRetries:3})
}
