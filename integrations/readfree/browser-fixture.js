// Playwright evaluates this function inside an isolated browser context.
// Only the book, chapter source and navigation trace are synthetic.
export async function exerciseReader({variant, trace, scroll, latencyMs, dwellMs}) {
  const {openReader} = await import('/'+variant+'/reader.js')
  const root = document.querySelector('main')
  const find = selector => root.querySelector(selector)
  const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
  const frame = () => new Promise(resolve=>requestAnimationFrame(resolve))
  const require = (ok,detail) => {
    if (!ok) throw new Error(variant+' '+trace.join(',')+' / '+detail)
  }
  const chapters = Array.from({length:50},(_,i)=>({title:'航行记录 第 '+(i+1)+' 章'}))
  // Short, single-line paragraphs limit sensitivity to fonts and line wrapping.
  const bodies = chapters.map((chapter,n)=>Array.from({length:24},(_,i)=>
    '航段 '+(n+1)+' 的第 '+(i+1)+' 个观测点，记录海面与风向的变化。').join('\n\n'))
  const book = {title:'海上观测手记',kind:'novel',chapters}
  const calls = [], waits = [], mounted = []
  const toasts = []
  let pending = 0, completed = 0, peakArticles = 0
  let close
  const api = {
    lang:'zh',save(){},close(){},toast:message=>toasts.push(message),
    async loadChapter(n,signal) {
      calls.push(n)
      pending++
      try {
        await delay(latencyMs)
        signal.throwIfAborted()
        completed++
        return {...chapters[n],text:bodies[n]}
      } finally {
        pending--
      }
    }
  }
  const active = () => find('.rf-viewport article[aria-current=true]')
  const inspect = n => {
    const article = active()
    if (find('.rf-retry-actions') || find('.rf-boundary') || toasts.length) {
      throw Error('Reader reported a loading failure at '+n)
    }
    if (find('.rf-loading') || article?.dataset.part!==String(n)) return false
    const body = article.querySelector('.rf-prose')
    const view = find('.rf-viewport')
    if (!body?.textContent.includes('航段 '+(n+1)+' 的第 1 个观测点')) return false
    if (find('.rf-meta small').textContent!==chapters[n].title) return false
    const rect = body.getBoundingClientRect(), viewport = view.getBoundingClientRect()
    if (rect.top>=viewport.bottom || rect.bottom<=viewport.top || rect.width===0) return false
    const count = view.querySelectorAll('article').length
    peakArticles = Math.max(peakArticles,count)
    require(count<=3,'more than three articles mounted')
    require(view.querySelectorAll('article[aria-current=true]').length===1,'ambiguous cursor')
    return true
  }
  const control = selector => {
    const button = find(selector)
    require(button && !button.disabled && button.getClientRects().length,'unavailable '+selector)
    return button
  }
  let geometry
  try {
    await document.fonts.ready
    for (const [step,n] of trace.entries()) {
      let button
      if (step && Math.abs(n-trace[step-1])===1) {
        const action = n>trace[step-1] ? 'last' : 'first'
        button = control('.rf-foot [data-act="'+action+'"]')
      } else if (step) {
        control('.rf-head [data-act="toc"]').click()
        button = control('.rf-list [data-chapter="'+n+'"]')
        button.scrollIntoView({block:'center'})
      }
      if (find('article[data-part="'+n+'"]')) mounted.push(step)
      const start = performance.now()
      if (button) button.click()
      else close = openReader(root,book,api)
      // Sample at frame boundaries, not by the source promise resolving. The
      // heading, current article and a nonempty visible body must all agree.
      do {
        await frame()
        require(performance.now()-start<4000,'timeout at '+n)
      } while (!inspect(n))
      waits.push(Math.round((performance.now()-start)*10)/10)
      const view = find('.rf-viewport')
      const height = active().offsetHeight
      require(height > view.clientHeight*1.25 && height < view.clientHeight*3,
        'chapter height '+height+' outside probe range for viewport '+view.clientHeight)
      if (!geometry) geometry = {viewPx:view.clientHeight,chapterPx:height}
      if (scroll && trace[step+1]===n+1) {
        view.scrollTop = active().offsetTop + Math.floor((height-view.clientHeight)*0.45)
      }
      // The purpose of this workload is settled navigation. Allow the browser
      // two frame boundaries to issue any late prefetch before the next visit.
      await delay(dwellMs)
      for (let stable=0;stable<2;) {
        await frame()
        require(performance.now()-start<5000,'loads did not settle at '+n)
        stable = pending ? 0 : stable+1
      }
      require(inspect(n),'cursor or content changed during dwell at '+n)
    }
  } finally {
    close?.()
  }
  require(calls.length===completed && !pending && !root.childElementCount,'incomplete teardown')
  return {calls,waits,mounted,peakArticles,geometry}
}
