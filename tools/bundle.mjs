import {readFile, mkdir, writeFile} from 'node:fs/promises'
import {posix} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = new URL('../', import.meta.url)
export const sources = [
  'src/policy.js','src/pool.js','src/cache.js','src/engine.js','src/replay.js',
  'lab/data.js','lab/input.js','lab/study-data.js','lab/study.js','lab/app.js'
]
const read = file => readFile(new URL(file,root), 'utf8')

function exactlyOnce(original, marker, replacement) {
  const pieces = original.split(marker)
  if (pieces.length !== 2) throw new Error('Expected a single ' + marker)
  return pieces.join(replacement)
}

// Preserve native ES module scopes. Only named, relative, single-line imports
// in the audited lab graph are allowed; no eval(), dependency downloads or CDN.
export async function bundle() {
  const imports = {}
  for (const file of sources) {
    const source = await read(file)
    const linked = source.replace(/^(import \{[^\n]*\} from )['"]([^'"]+)['"]\s*$/gm, (_,head,raw) => {
      const target = posix.normalize(posix.join(posix.dirname(file), raw))
      if (!raw.startsWith('.') || !sources.includes(target)) throw new Error('Unlisted module: '+raw)
      return head + JSON.stringify('cf/'+target) + '\n'
    })
    if (/^\s*import\s+(?!\{[^\n]*\} from "cf\/)|\bimport\s*\(/m.test(linked)) {
      throw new Error('Unsupported import form: '+file)
    }
    imports['cf/'+file] = 'data:text/javascript;base64,' + Buffer.from(linked).toString('base64')
  }
  const css = await read('lab/lab.css')
  if (/<\/style|@import|url\(\s*['"]?https?:/i.test(css)) throw new Error('Unexpected stylesheet dependency')
  const withStyles = exactlyOnce(await read('lab/index.html'),
    '<link rel="stylesheet" href="./lab.css">', '<style>\n'+css+'\n</style>')
  return exactlyOnce(withStyles,'<script type="module" src="./app.js"></script>',
    '<script type="importmap">'+JSON.stringify({imports})+'</script>\n  <script type="module">import "cf/lab/app.js"</script>')
}

export async function writeLab() {
  const html = await bundle()
  const output = new URL('dist/CacheFlow-Lab.html',root)
  await mkdir(new URL('dist/',root), {recursive:true})
  await writeFile(output, html)
  console.log('Offline lab: '+fileURLToPath(output)+' ('+Buffer.byteLength(html)+' bytes)')
}
