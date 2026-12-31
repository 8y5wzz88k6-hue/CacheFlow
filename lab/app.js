import { scenarios, compare } from './data.js'
import { decodeInput } from './input.js'
import { loadFrontier } from '../src/replay.js'
import { installStudy, checkedDescription } from './study.js'
import { version } from './study-data.js'

const byId = id => document.getElementById(id)
const display = {adaptive:'CacheFlow', fixed:'双向预读', demand:'按需加载'}
const tones = {adaptive:'#2357d4', fixed:'#0e9389', demand:'#8aa0bc'}
const statusText = {hit:'命中', joined:'等待预读', miss:'新加载'}
const decisions = {
  'first-access':'首次访问', 'non-adjacent':'跳章，暂停预读', reacquiring:'观察新方向',
  'local-reuse':'限制在近期章节', 'direction-change':'折返，暂停预读',
  'known-reversal':'折返，准备已读邻章', 'known-successor':'回到熟悉的阅读路径',
  'resumed-run':'恢复之前的阅读方向', 'in-flight-handoff':'提前启动单章请求',
  'latency-bound':'提前规划多章', fixed:'双向预读', demand:'按需加载'
}
const controls = [
  {key:'capacityKiB', label:'缓存预算', unit:'KiB', min:96, max:1024, value:256},
  {key:'latencyMs', label:'单次加载延迟', unit:'ms', min:10, max:400, value:80},
  {key:'dwellMs', label:'每章停留时间', unit:'ms', min:10, max:600, value:120}
]
const parameters = Object.fromEntries(controls.map(({key,value}) => [key,value]))
const number = n => n.toLocaleString('zh-CN', {maximumFractionDigits:1})
const rate = n => number(n*100) + '%'
const twoDigits = n => String(n).padStart(2,'0')
const chapterList = trace => trace.length ? trace.map(n=>n+1).join('、') : '无'
const clamp = (x,min,max) => Math.min(max,Math.max(min,x))
const plot = byId('plot')
const slider = byId('seek')
let selected = scenarios[0]
let studyCase
let runs = []
let step = 7
let playback = null
let revision = 0
let recomputeTimer
let plotScale

function paintRange(input) {
  const percent = (input.valueAsNumber - input.min) / (input.max - input.min)
  input.style.setProperty('--pct', rate(percent))
}

function sparkline(values) {
  const min = Math.min(...values)
  const span = Math.max(1, Math.max(...values)-min)
  const points = values.map((n,i)=>`${1+26*i/(values.length-1)},${14-12*(n-min)/span}`)
  return `<svg aria-hidden="true" viewBox="0 0 28 16"><polyline points="${points.join(' ')}"/></svg>`
}

function chooseScenario(scenario, reference) {
  studyCase = reference
  if (scenario.id === 'custom' && !byId('scenario').querySelector('[value="custom"]')) {
    const option = new Option('自定义','custom')
    option.disabled = true
    byId('scenario').add(option)
  }
  selected = scenario
  for (const button of byId('scenarios').children) {
    button.setAttribute('aria-pressed', String(button.dataset.scenario === selected.id))
  }
  byId('customize').setAttribute('aria-pressed', String(selected.id === 'custom'))
  byId('scenario').value = selected.id
  byId('scenario-info').textContent = selected.description
  step = Math.min(step,selected.trace.length-1)
  runExperiment()
}

function setupScenarios() {
  for (const scenario of scenarios) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.scenario = scenario.id
    button.title = scenario.description
    button.innerHTML = sparkline(scenario.trace)
    button.append(scenario.name)
    button.addEventListener('click', () => chooseScenario(scenario))
    byId('scenarios').append(button)
    byId('scenario').add(new Option(scenario.name,scenario.id))
  }
  byId('scenario').addEventListener('change', event => {
    const item = scenarios.find(s=>s.id === event.target.value)
    if (item) chooseScenario(item)
  })
  byId('customize').addEventListener('click', () => {
    byId('trace').value = selected.trace.map(n=>n+1).join(', ')
    byId('length').value = selected.length
    byId('invalid').hidden = true
    openDialog('custom-dialog')
    byId('trace').focus()
    byId('trace').select()
  })
  byId('custom-form').addEventListener('submit', event => {
    event.preventDefault()
    const length = byId('length').valueAsNumber
    const tokens = byId('trace').value.normalize('NFKC').trim().split(/[\s,、;]+/).filter(Boolean)
    const message = byId('invalid')
    if (tokens.length < 2 || tokens.length > 64) {
      message.textContent = '请提供 2 到 64 步的访问轨迹。'
    } else if (tokens.some(s => !/^\d+$/.test(s) || +s < 1 || +s > length)) {
      message.textContent = `每个章节号都必须是 1 到 ${length} 之间的整数。`
    } else {
      const trace = tokens.map(s => +s-1)
      const distinct = new Set(trace).size
      byId('custom-dialog').close()
      step = 0
      chooseScenario({id:'custom',name:'自定义',trace,length,
        description:`全书 ${length} 章，这段轨迹访问了其中的 ${distinct} 章。`})
      return
    }
    message.hidden = false
    byId('trace').focus()
  })
}

function setupParameters() {
  const writers = []
  for (const {key,label,unit,min,max,value} of controls) {
    const group = document.createElement('div')
    group.className = 'parameter'
    group.innerHTML = `<div class="parameter-label">
      <label for="${key}">${label}</label>
      <div class="value-field">
        <input id="${key}-value" aria-label="${label}，单位 ${unit}" type="number" inputmode="numeric"
          min="${min}" max="${max}" step="1" value="${value}">
        <span>${unit}</span>
      </div>
    </div>
    <input type="range" id="${key}" min="${min}" max="${max}" value="${value}" step="1">`
    byId('parameters').append(group)
    const range = byId(key)
    const field = byId(key+'-value')
    const write = n => {
      parameters[key] = n
      field.value = range.value = n
      range.setAttribute('aria-valuetext', n+' '+unit)
      paintRange(range)
    }
    writers.push(values=>write(values?.[key] ?? value))
    write(value)
    range.addEventListener('input', () => {
      write(range.valueAsNumber)
      runExperiment(70)
    })
    field.addEventListener('change', () => {
      const n = field.valueAsNumber
      write(Number.isFinite(n) ? clamp(Math.round(n),min,max) : parameters[key])
      runExperiment()
    })
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') field.blur()
    })
  }
  byId('reset').addEventListener('click', () => {
    for (const write of writers) write()
    runExperiment()
  })
  installStudy(openDialog, row => {
    for (const write of writers) write(row.parameters)
    step = 0
    const {length,trace,id}=row.session
    chooseScenario({id:'custom',name:'自定义',length,trace,description:'独立轨迹 '+id},row)
  })
  byId('import').onclick = () => {
    pause()
    byId('file').click()
  }
  byId('file').onchange = async event => {
    const file = event.target.files[0]
    if (!file) return
    event.target.value = ''
    const ticket = revision
    try {
      if (file.size > 2*1024*1024) throw new Error('file too large')
      const {scenario,parameters:values} = decodeInput(await file.text())
      if (ticket !== revision) return
      if (scenario.length > 512 || scenario.trace.length < 2 || scenario.trace.length > 64 ||
          controls.some(({key,min,max})=>values[key]<min || values[key]>max)) throw new Error('outside lab range')
      for (const write of writers) write(values)
      step = 0
      chooseScenario({...scenario,description:'已按导入的 '+scenario.trace.length+' 步轨迹和参数重新计算。'})
    } catch {
      if (ticket !== revision) return
      byId('failure').textContent = '导入失败。请选择实验室导出的单份 JSON 文件（最多 2 MiB），并检查轨迹与参数范围。'
      byId('failure').hidden = false
    }
  }
}

// A changed slider invalidates the previous run immediately, even while debouncing.
function runExperiment(delay = 0) {
  pause()
  const ticket = ++revision
  clearTimeout(recomputeTimer)
  runs = []
  plotScale = null
  byId('failure').hidden = true
  if (studyCase) byId('scenario-info').textContent = selected.description
  byId('live').textContent = '正在计算对照结果。'
  for (const id of ['more','seek','prev','play','next','strategy','export']) byId(id).disabled = true
  recomputeTimer = setTimeout(async () => {
    try {
      const data = await compare({scenario:selected, ...parameters})
      if (ticket !== revision) return
      runs = data
      if (studyCase) {
        const result=checkedDescription(studyCase,parameters,runs[2].stats)
        byId('scenario-info').textContent=result.message
        if (result.mismatch) {
          byId('failure').textContent='复算指标与版本记录不符，请检查构建版本。'
          byId('failure').hidden=false
        }
      }
      slider.max = String(selected.trace.length)
      showSummary()
      showStep(step)
      for (const id of ['more','seek','play','strategy','export']) byId(id).disabled = false
      byId('live').textContent = selected.name + '，' + byId('difference').textContent
    } catch (error) {
      if (ticket !== revision) return
      console.error(error)
      runs = []
      plot.replaceChildren()
      byId('snapshot').replaceChildren()
      byId('summaries').replaceChildren()
      byId('difference').textContent = ''
      byId('trace-size').textContent = ''
      byId('progress').textContent = ''
      byId('live').textContent = ''
      byId('failure').textContent = '没有完成本轮计算，请重置参数或切换访问模式后重试。'
      byId('failure').hidden = false
    }
  }, delay)
}

function showSummary() {
  const max = Math.max(1,...runs.map(r=>r.stats.totalWaitMs))
  byId('trace-size').textContent = selected.trace.length + ' 次访问'
  byId('summaries').innerHTML = runs.map(({id,stats:s}) =>
    `<tr style="--series:${tones[id]}">
      <th scope="row"><i class="swatch"></i>${display[id]}</th>
      <td><div class="with-bar">
        <div class="track"><i style="width:${rate(s.totalWaitMs/max)}"></i></div>
        <span>${number(s.totalWaitMs)} ms</span>
      </div></td>
      <td>${rate(s.hitRate)}</td><td>${s.loads}</td><td>${s.wasted}</td>
    </tr>`).join('')
  const [, {stats:fixed}, {stats:adaptive}] = runs
  const load = adaptive.loads-fixed.loads
  const wait = adaptive.totalWaitMs-fixed.totalWaitMs
  const countDelta = load === 0 ? '加载次数不变' : `${load>0?'多':'少'}加载 ${Math.abs(load)} 次`
  const timeDelta = wait === 0 ? '累计等待不变' : `累计${wait>0?'多':'少'}等 ${number(Math.abs(wait))} ms`
  byId('difference').innerHTML =
    `与双向预读相比，CacheFlow <strong>${countDelta}</strong>，<strong>${timeDelta}</strong>。`
}

function showBudget() {
  const points = loadFrontier(runs)
  const control = byId('budget')
  control.max = String(Math.max(...runs.map(r=>r.stats.loads)))
  control.value = control.max
  const update = () => {
    const cap = control.valueAsNumber
    const best = points.findLast(p=>p.loads<=cap)
    byId('cap').textContent = cap+' 次'
    control.setAttribute('aria-valuetext',cap+' 次')
    paintRange(control)
    byId('choice').textContent = best
      ? best.strategies.map(id=>display[id]).join(' / ')+' · 加载 '+best.loads+' 次，累计等待 '+number(best.waitMs)+' ms'
      : '本轮没有符合条件的策略，最少需要加载 '+points[0].loads+' 次。'
  }
  control.oninput = update
  update()
}

function showMetrics() {
  showBudget()
  const rows = [
    ['总访问次数','requests'],['命中次数','hits'],['命中率','hitRate'],
    ['等待预读次数','joined'],['新加载次数','misses'],
    ['累计等待','totalWaitMs','ms'],['平均等待','avgWaitMs','ms'],
    ['P95 等待','p95WaitMs','ms'],['含停留总时长','elapsedMs','ms'],
    ['底层加载次数','loads'],['中止次数','aborted'],['完成加载量','transferredKiB','KiB'],
    ['预读完成次数','prefetched'],['有效预读次数','useful'],['无效预读次数','wasted'],
    ['无效预读量','wastedKiB','KiB'],['缓存淘汰次数','evictions'],['缓存峰值','peakKiB','KiB']
  ]
  const columns = runs.map(({id}) => {
    const full = display[id]
    const short = {demand:'按需',fixed:'双向',adaptive:'CacheFlow'}[id]
    return `<th scope="col" aria-label="${full}"><span class="wide">${full}</span><span class="narrow">${short}</span></th>`
  }).join('')
  const body = rows.map(([label,key,unit]) => {
    const values = runs.map(({stats}) => key==='hitRate' ? rate(stats[key]) : number(stats[key]))
    return `<tr><th scope="row">${label}${unit ? ' ('+unit+')' : ''}</th>${values.map(v=>'<td>'+v+'</td>').join('')}</tr>`
  })
  byId('details').innerHTML = `<table>
    <thead><tr><th scope="col">指标</th>${columns}</tr></thead>
    <tbody>${body.join('')}</tbody></table>`
  openDialog('metrics')
  byId('metrics').scrollTop = 0
}

function showSnapshot() {
  const run = runs.find(item => item.id === byId('strategy').value)
  const s = run.steps[step]
  const repeated = step > 0 && run.steps[step-1].position === s.position
  const mode = run.id === 'adaptive' && repeated ? '同章重读'
    : decisions[s.reason] ?? (s.direction === -1 ? '反向连读' : '向前连读')
  const chips = s.cache.map(n => `<span class="chip${n===s.position?' current':''}">${n+1}</span>`)
  byId('snapshot').innerHTML = `<div class="inspector-line">
      <div class="position"><small>第 ${step+1} 步</small>第 ${s.position+1} 章</div>
      <span class="state ${s.status}">${statusText[s.status]}</span>
    </div>
    <div class="timing"><span>${mode}</span><span>等待 <b>${number(s.waitMs)} ms</b></span></div>
    <div class="memory-label"><span>缓存中的章节</span>
      <span><b>${s.usedKiB}</b> / ${parameters.capacityKiB} KiB</span>
    </div>
    <div class="memory"><i style="width:${rate(s.usedKiB/parameters.capacityKiB)}"></i></div>
    <div class="chips" title="左侧为最近使用的章节">${chips.join('') || '空'}</div>
    <div class="prefetch"><span>本步预读 <b>${chapterList(s.prefetch)}</b></span>
      <span>仍在加载 <b>${chapterList(s.pending)}</b></span>
    </div>`
}

// These coordinates also drive pointer hit-testing. Step spacing is deliberately
// uniform, since different policies need different amounts of virtual time.
function drawPlot() {
  if (!runs.length) return
  const w = plot.clientWidth, h = plot.clientHeight
  if (!w || !h) return
  const compact = w < 500
  const {trace,length} = selected
  const left = compact ? 64 : 93
  const column = (w-left-4)/trace.length
  const lane = clamp(h*.11,24,34)
  const top = 14, bottom = h-3*lane-29
  const x = i => left+column*(i+.5)
  const y = n => length>1 ? bottom-(bottom-top)*n/(length-1) : (top+bottom)/2
  const laneY = i => h-(2.5-i)*lane
  const cellW = Math.min(40,Math.max(1.6,column-(column>12?5:column*.28)))
  const cellH = Math.round(lane*.56)
  const tickEvery = Math.max(1,Math.ceil(20/column))
  const cx = x(step), cy = y(trace[step])
  plotScale = {left,column}
  const svg = [`<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" font-size="${compact?10:12}">
    <defs>
      <pattern id="hatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(33)">
        <rect width="6" height="6" fill="#ffc477"/><rect width="2" height="6" fill="#996336"/>
      </pattern>
    </defs>`]
  const divisions = compact ? 3 : 4
  const ticks = new Set([1])
  for (let n=1;n<=divisions;n++) ticks.add(Math.max(1,Math.round(length*n/divisions)))
  for (const chapter of ticks) {
    const py = y(chapter-1)
    svg.push(`<path d="M${left} ${py}H${w-4}" stroke="#345474" stroke-dasharray="3 4"/>
      <text class="axis" text-anchor="end" x="${left-13}" y="${py+4}">${chapter}${chapter===length?' 章':''}</text>`)
  }
  svg.push(`<text class="axis" text-anchor="end" x="${left-13}" y="${bottom+18}">步</text>`)
  for (let i=0;i<trace.length;i+=tickEvery) {
    svg.push(`<path d="M${x(i)} ${top}V${bottom}" stroke="#234566"/>
      <text class="axis" text-anchor="middle" x="${x(i)}" y="${bottom+18}">${i+1}</text>`)
  }
  const path = trace.map((n,i)=>`${x(i)},${y(n)}`).join(' ')
  svg.push(`<polygon fill="#76d6ff" fill-opacity=".095" points="${x(0)},${bottom} ${path} ${x(trace.length-1)},${bottom}"/>
    <polyline fill="none" stroke="#87daff" stroke-width="${compact?1.75:2.35}" stroke-linecap="round" stroke-linejoin="round" points="${path}"/>`)
  if (column > 9) trace.forEach((n,i) => {
    svg.push(`<circle cx="${x(i)}" cy="${y(n)}" r="${column>19?3.2:2.15}" fill="#9be3ff" stroke="#102e52" stroke-width="1.3"/>`)
  })
  const fills = {hit:'fill="#63e2c7"',joined:'fill="url(#hatch)" stroke="#ffc477"',
    miss:'fill="#314f70" stroke="#92abc4"'}
  runs.forEach(({id,steps},row) => {
    const active = id === byId('strategy').value
    const label = compact ? {adaptive:'CacheFlow',fixed:'双向',demand:'按需'}[id] : display[id]
    svg.push(`<text class="${active?'selected-lane':'lane'}" x="0" y="${laneY(row)+4}" font-size="${compact?10.5:13}">${label}</text>`)
    steps.forEach(({status},i) => {
      svg.push(`<rect x="${x(i)-cellW/2}" y="${laneY(row)-cellH/2}" width="${cellW}" height="${cellH}"
        rx="${Math.min(3,cellW/4)}" ${fills[status]} stroke-width="${column < 6 ? 0.5 : 1}"/>`)
    })
  })
  const band = clamp(column-1,5,48)
  const badge = clamp(cx,left+23,w-30)
  const by = cy < 37 ? cy+22 : cy-22
  svg.push(`<rect x="${cx-band/2}" y="2" width="${band}" height="${h-5}" rx="${Math.min(band/2,6)}"
      stroke="#fff" stroke-opacity=".72" fill="#fff" fill-opacity=".09"/>
    <path d="M${cx} ${top}V${bottom}" stroke="white" stroke-opacity=".6" stroke-dasharray="3 3"/>
    <circle cx="${cx}" cy="${cy}" r="9" fill="#fff" fill-opacity=".25"/>
    <circle cx="${cx}" cy="${cy}" r="4.7" fill="#102e52" stroke="#fff" stroke-width="2.5"/>
    <rect x="${badge-27}" y="${by-10}" width="54" height="20" rx="5" fill="#f1fbff"/>
    <text class="focus-label" x="${badge}" y="${by+4}" font-size="12" text-anchor="middle">${trace[step]+1} 章</text></svg>`)
  plot.innerHTML = svg.join('')
}

function showStep(next) {
  if (!runs.length) return
  const {trace} = selected
  step = clamp(next,0,trace.length-1)
  slider.value = step+1
  paintRange(slider)
  byId('prev').disabled = step === 0
  byId('next').disabled = step === trace.length-1
  byId('progress').innerHTML = `<b>${twoDigits(step+1)}</b> / ${twoDigits(trace.length)}`
  const states = runs.map(r=>display[r.id]+statusText[r.steps[step].status]).join('，')
  const label = `第 ${step+1} 步，共 ${trace.length} 步。第 ${trace[step]+1} 章。${states}`
  slider.setAttribute('aria-valuetext',label)
  plot.setAttribute('aria-label',label)
  showSnapshot()
  drawPlot()
}

function updatePlayIcon() {
  const label = playback === null ? '播放' : '暂停'
  byId('play').setAttribute('aria-label',label)
  byId('play').title = label
  byId('play-icon').setAttribute('href',playback === null ? '#i-play' : '#i-pause')
}

function pause() {
  clearInterval(playback)
  playback = null
  updatePlayIcon()
}

function play() {
  if (!runs.length) return
  if (step === selected.trace.length-1) showStep(0)
  playback = setInterval(() => {
    showStep(step+1)
    if (step === selected.trace.length-1) pause()
  }, 850/Number(byId('speed').value))
  updatePlayIcon()
}

function togglePlayback() {
  if (playback === null) play()
  else pause()
}

function seek(index) {
  pause()
  showStep(index)
}

function setupPlayback() {
  byId('prev').onclick = () => seek(step-1)
  byId('next').onclick = () => seek(step+1)
  byId('play').onclick = togglePlayback
  slider.oninput = () => seek(slider.valueAsNumber-1)
  byId('speed').onchange = () => {
    if (playback !== null) {
      pause()
      play()
    }
  }
  byId('strategy').onchange = () => showStep(step)
  const scrub = event => {
    if (!plotScale) return
    const {left,column} = plotScale
    const pos = event.clientX-plot.getBoundingClientRect().left
    seek(Math.floor((pos-left)/column))
  }
  plot.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || !plotScale) return
    if (event.clientX-plot.getBoundingClientRect().left < plotScale.left) return
    plot.setPointerCapture(event.pointerId)
    scrub(event)
  }
  plot.onpointermove = event => {
    if (plot.hasPointerCapture(event.pointerId)) scrub(event)
  }
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) pause() })
  document.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing || document.querySelector('dialog[open]')) return
    if (event.target.closest('select, textarea, input') && event.target !== slider) return
    if (event.key === ' ' && !event.target.closest('button')) {
      event.preventDefault()
      if (!event.repeat) togglePlayback()
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      seek(step + (event.key==='ArrowLeft'?-1:1))
    }
  })
  new ResizeObserver(drawPlot).observe(plot)
}

function openDialog(id) {
  pause()
  byId(id).showModal()
}

function exportData() {
  if (!runs.length) return
  const report = {schemaVersion:1,engineVersion:version,scenario:selected,parameters,chapterIndexBase:0,runs}
  const blob = new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'})
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `cacheflow-${selected.id}-${parameters.capacityKiB}KiB-${parameters.latencyMs}ms-${parameters.dwellMs}ms.json`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(()=>URL.revokeObjectURL(url),10000)
}

byId('help').onclick = () => openDialog('guide')
byId('more').onclick = showMetrics
byId('export').onclick = exportData
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => button.closest('dialog').close()
}
setupParameters()
setupScenarios()
setupPlayback()
chooseScenario(selected)
