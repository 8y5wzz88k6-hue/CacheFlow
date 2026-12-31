import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sources} from './bundle.mjs'

const root = new URL('../',import.meta.url)
const types = {html:'text/html',css:'text/css',js:'text/javascript'}
const files = new Set([...sources,'lab/index.html','lab/lab.css','dist/CacheFlow-Lab.html'])

export function serve(port=0) {
  const server = createServer(async (req,res) => {
    const {port} = server.address()
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' data:; img-src data:; base-uri 'none'; frame-ancestors 'none'")
    if (!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)) return res.writeHead(421).end()
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end()
    const path = req.url.split('?')[0]
    if (path==='/' || path==='/lab') return res.writeHead(302,{Location:'/lab/'}).end()
    const target = path === '/lab/' ? 'lab/index.html' : path.slice(1)
    if (!files.has(target)) return res.writeHead(404).end()
    try {
      const data = await readFile(new URL(target,root))
      res.writeHead(200,{'Content-Type':types[target.split('.').at(-1)]+'; charset=utf-8','Content-Length':data.length})
      res.end(req.method==='HEAD' ? undefined : data)
    } catch {
      res.writeHead(404).end()
    }
  })
  return new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(port,'127.0.0.1',()=>resolve(server))
  })
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 4077)
  if (!Number.isInteger(port) || port<0 || port>65535) throw new RangeError('Choose a port in [0,65535]')
  const server = await serve(port)
  console.log('CacheFlow lab http://127.0.0.1:'+server.address().port+'/lab/')
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close())
}
