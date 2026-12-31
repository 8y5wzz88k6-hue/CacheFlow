import { readFileSync } from 'node:fs';

// Keep the integration reviewable and fail before writing if upstream drifted.
export function replaceOnce(text, from, to) {
  const index = text.indexOf(from);
  if (!from || index < 0 || text.indexOf(from, index + 1) >= 0) {
    throw new Error('ReadFree patch anchor missing or ambiguous: ' + from.slice(0, 65));
  }
  return text.slice(0, index) + to + text.slice(index + from.length);
}

function continuous(text) {
  text = `import {AccessPolicy} from './cacheflow-policy.js'
import {viewportGate} from './cacheflow-viewport.js'
` + text;
  text = replaceOnce(text, ' let current,frame,lastTop', ` let current,frame,lastTop
 const gate=viewportGate(new AccessPolicy({maxLookahead:1}))
 function intent(delta){
  if(!current||book.kind!=='novel'||!delta)return
  gate.intent(delta)
  schedule()
 }`);
  text = replaceOnce(text, '  current=part\n  part.node.dataset.part', `  current=part
  gate.visit(part.index)
  part.node.dataset.part`);
  text = replaceOnce(text, '  current=part\n  const relative=', `  current=part
  gate.visit(part.index)
  const relative=`);
  text = replaceOnce(text, '  lastTop=y\n', `  if(back||forward)gate.intent(back?-1:1)
  lastTop=y
`);
  text = replaceOnce(text, `   if(current.node.offsetHeight-y<view.clientHeight*3)prepare(1)
   if(y<view.clientHeight)prepare(-1)`, `   const height=view.clientHeight,remaining=current.node.offsetHeight-y
   const eligible=d=>book.kind!=='novel'||gate.allows(d,height,remaining,current.index===book.chapters.length-1,current.node.offsetHeight)
   if(remaining<height*3&&eligible(1))prepare(1)
   if(y<height&&eligible(-1))prepare(-1)`);
  return replaceOnce(text, 'return {start,clear,locate,', 'return {start,clear,intent,locate,');
}

// An explicit adjacent action carries a direction even when the old viewport
// is cleared by go(). Apply it to the newly selected chapter, never the old one.
function buttons(text) {
  text = replaceOnce(text, "async function go(target, resume = {}, url = '', direction = '')",
    "async function go(target, resume = {}, url = '', direction = '', stepIntent = 0)");
  text = replaceOnce(text, 'if (book.chapters[target]) go(target,start)',
    "if (book.chapters[target]) go(target,start,'','',d)");
  text = replaceOnce(text, 'go(target,start,chapter[direction],direction)',
    'go(target,start,chapter[direction],direction,d)');
  text = replaceOnce(text, 'retry = () => go(target,resume,url,direction)',
    'retry = () => go(target,resume,url,direction,stepIntent)');
  text = replaceOnce(text, '      restore();measure();update()\n      return',
    '      restore();measure();update()\n      if(stepIntent)stream.intent(stepIntent)\n      return');
  return replaceOnce(text, '      if (pdf) applyStyle()\n      draw()',
    '      if (pdf) applyStyle()\n      draw()\n      if(stepIntent)stream.intent(stepIntent)');
}

function reader(text) {
  // This signal also controls manual follow() cancellation. Keep extension of an
  // online table of contents explicit, independent of how that signal was made.
  text = replaceOnce(text, "api.follow(chapter.next,'next',index,signal)",
    "api.follow(chapter.next,'next',index,signal,true)");
  text = replaceOnce(text, 'api.follow(url,direction,index)', 'api.follow(url,direction,index,controller.signal)');
  text = replaceOnce(text, 'entry.text===\'string\'?entry:await api.loadChapter(n,signal)',
    'entry.text===\'string\'?entry:await api.loadChapter(n,signal,true)');
  text = replaceOnce(text, 'entry.images?.length?entry:await api.loadChapter(n,signal)',
    'entry.images?.length?entry:await api.loadChapter(n,signal,true)');
  // Unlike manual scrolling, the progress slider calls restore(), which sets
  // lastTop before locate() sees the change. Record the direction first.
  text = replaceOnce(text, '      offset=Number(seek.value)/1000', `      const target=Number(seek.value)/1000
      stream.intent(target-offset)
      offset=target`);
  // At scrollTop=0 a browser may dispatch wheel/touch but no scroll event.
  text = replaceOnce(text, "  on(shell,'wheel',event=>{", `  let touchY
  on(view,'touchstart',event=>{touchY=event.touches[0]?.clientY})
  on(view,'touchmove',event=>{
    const y=event.touches[0]?.clientY
    if(!busy&&!panel&&isText()&&y!=null&&touchY!=null)stream.intent(touchY-y)
    touchY=y
  })
  on(shell,'wheel',event=>{
    if(isText()&&!panel&&!busy&&!event.ctrlKey&&!event.metaKey)stream.intent(event.deltaY)`);
  return replaceOnce(text, "    const key=event.key.toLowerCase()", `    const key=event.key.toLowerCase()
    if(!busy&&!panel&&isText()&&key==='arrowup')stream.intent(-1)`);
}

function server(text) {
  text = `import {RequestPool} from './lib/cacheflow-pool.mjs';
import {subscribe} from './lib/cacheflow-subscription.mjs';
` + text;
  text = replaceOnce(text, 'proxyEnv=process.env', 'onChapterEvent,proxyEnv=process.env');
  text = replaceOnce(text, 'const guarded=load=>async(...args)=>{', 'const guarded=(load,task)=>async(...args)=>{');
  text = replaceOnce(text, '    const {signal}=network;', `    const signal=task?AbortSignal.any([network.signal,task]):network.signal;
    signal.throwIfAborted();`);
  text = replaceOnce(text, `  function requestChapter(book,url){
    const key=JSON.stringify([book.id,book.source,url]);
    if(!inFlight.has(key)){
      const pending=Promise.resolve().then(()=>remote(url,{...book.opts,mode:undefined}));
      inFlight.set(key,pending.finally(()=>inFlight.delete(key)));
    }
    return inFlight.get(key);
  }`, `  const chapterPool=new RequestPool({
    concurrency:4,speculativeLimit:3,
    onEvent({type,kind,subscribers}){if(check)onChapterEvent?.({type,kind,subscribers})}
  });
  function requestChapter(book,url,res,kind){
    requireNetwork();
    const key=JSON.stringify([book.id,book.source,url]);
    return subscribe(chapterPool,key,signal=>{
      checkSource(book.id,book.source);
      return guarded(readBook,signal)(url,{...book.opts,mode:undefined});
    },res,network.signal,kind);
  }`);
  text = replaceOnce(text, 'requestChapter(book,ch.url)', "requestChapter(book,ch.url,res,'save')");
  text = replaceOnce(text, 'requestChapter(b,target)', "requestChapter(b,target,res,p.prefetch===true?'prefetch':'demand')");
  text = replaceOnce(text, '      if(res.headersSent)return res.end();', '      if(res.destroyed)return;\n      if(res.headersSent)return res.end();');
  text = replaceOnce(text, '    network.abort();', '    network.abort();\n    chapterPool.close();');
  return text;
}

export function adapt(files, {buttonIntent = true} = {}) {
  const patched = new Map(files);
  const transform = (path, patch) => {
    const input = files.get(path).toString('utf8');
    const prefix = path.endsWith('.ps1') ? '#' : '//';
    patched.set(path, Buffer.from(prefix+' Modified for the local CacheFlow experiment.\n'+patch(input)));
  };
  transform('web/continuous.js', continuous);
  transform('web/reader.js', text => reader(buttonIntent ? buttons(text) : text));
  transform('web/shelf.js', text => replaceOnce(text,
    `loadChapter:(index,signal)=>load({index},signal),
  follow:(url,direction,from,signal)=>load({url,direction,from,extend:!!signal},signal)`,
    `loadChapter:(index,signal,prefetch=false)=>load({index,prefetch},signal),
  follow:(url,direction,from,signal,prefetch=false)=>load({url,direction,from,extend:prefetch,prefetch},signal)`));
  transform('server.mjs', server);
  transform('tools/package.ps1', text => replaceOnce(
    replaceOnce(text, "'art','backup','collections'", "'art','backup','cacheflow-pool','cacheflow-subscription','collections'"),
    "'backup','chapters','contents'", "'backup','cacheflow-policy','cacheflow-viewport','chapters','contents'"));
  for (const [target, source] of [
    ['lib/cacheflow-pool.mjs', '../../src/pool.js'],
    ['lib/cacheflow-subscription.mjs', './subscription.mjs'],
    ['web/cacheflow-policy.js', '../../src/policy.js'],
    ['web/cacheflow-viewport.js', './viewport.js']
  ]) {
    if (patched.has(target)) throw new Error('ReadFree already contains ' + target);
    patched.set(target, readFileSync(new URL(source, import.meta.url)));
  }
  return patched;
}
