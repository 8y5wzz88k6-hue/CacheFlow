import { version, baselineVersion, sessions, measurements } from './study-data.js'

const modes = {
  forward:'正向顺读', backward:'反向回看', turnback:'短距离折返', directory:'目录跳读',
  revisit:'书签回访', stride:'跨章查阅', mixed:'混合阅读'
}
const metrics = ['totalWaitMs','loads','wastedKiB','aborted']
const labels = ['等待 (ms)','加载 (次)','未用 (KiB)','中止 (次)']
const number = n=>n.toLocaleString('zh-CN')
const delta = (a,b)=>!a ? (b?'新增':'持平') : a===b ? '持平' :
  (b>a?'+':'−')+Math.abs((b-a)/a*100).toFixed(2)+'%'

function decode([index,capacityKiB,latencyMs,dwellMs,...values]) {
  const before = values.slice(0,4), after = values.slice(4)
  return {session:sessions[index],parameters:{capacityKiB,latencyMs,dwellMs},
    before,after,diff:after[0]-before[0]}
}

export function checkedDescription(row,parameters,stats) {
  const tag=row.session.id+' · '
  if(Object.keys(row.parameters).some(k=>row.parameters[k]!==parameters[k])) {
    return {message:tag+'参数已改动，当前结果不参与版本核对。'}
  }
  const mismatch=metrics.some((key,i)=>row.after[i]!==stats[key])
  return {mismatch,message:tag+(mismatch?'复算出现差异':'四项指标复算一致')}
}

export function installStudy(openDialog,replay) {
  const get=id=>document.getElementById('study-'+id)
  const panel=get('panel'), select=get('case'), mode=get('mode')
  const best=get('best'), worst=get('worst')
  const compact=window.matchMedia('(max-width: 460px)')
  const rows=measurements.map(decode).sort((a,b)=>a.diff-b.diff)
  let visible, chosen
  for(const [id,name] of Object.entries(modes)) mode.add(new Option(name,id))
  get('old').textContent='v'+baselineVersion
  get('new').textContent='v'+version
  get('version').textContent='自适应预读  v'+baselineVersion+' → v'+version

  function choose(i) {
    chosen=visible[i]
    select.value=String(i)
    const {before,after,diff,parameters:p}=chosen
    get('profile').textContent='缓存 '+p.capacityKiB+' KiB · 加载 '+p.latencyMs+' ms · 停留 '+p.dwellMs+' ms'
    const note=diff===0?'等待不变':(diff<0?'少等 ':'多等 ')+number(Math.abs(diff))+' ms'
    get('result').textContent='等待 '+number(before[0])+' → '+number(after[0])+' ms，'+note+
      '。加载 '+before[1]+' → '+after[1]+' 次。'
    get('result').className=diff>0?'more':diff<0?'less':''
  }

  function labelOptions() {
    if(!visible) return
    for(const [i,{session,parameters:p}] of visible.entries()) {
      select.options[i].text=session.id+' · '+p.capacityKiB+' KiB · '+(compact.matches
        ? p.latencyMs+'/'+p.dwellMs+' ms'
        : '加载 '+p.latencyMs+' ms · 停留 '+p.dwellMs+' ms')
    }
  }
  compact.addEventListener('change',labelOptions)

  function filter() {
    visible=mode.value==='all'?rows:rows.filter(row=>row.session.mode===mode.value)
    const total=visible.length
    const less=visible.filter(row=>row.diff<0).length
    const more=visible.filter(row=>row.diff>0).length
    const same=total-less-more
    const count=new Set(visible.map(row=>row.session.id)).size
    get('subtitle').textContent=count+' 条轨迹 × '+total/count+' 组参数，共 '+total+' 组'
    get('band').innerHTML=[less,same,more].map(n=>'<i style="flex:'+n+'"></i>').join('')
    get('counts').innerHTML='<span>少等 '+less+' 组</span> <span>持平 '+same+' 组</span> <span>多等 '+more+' 组</span>'
    const sum=(arm,j)=>visible.reduce((n,row)=>n+row[arm][j],0)
    get('stats').querySelector('tbody').innerHTML=labels.map((label,i)=>{
      const a=sum('before',i), b=sum('after',i)
      return '<tr><th scope="row">'+label+'</th><td>'+number(a)+'</td><td>'+number(b)+'</td>'+
        '<td class="'+(b>a?'more':b<a?'less':'')+'">'+delta(a,b)+'</td></tr>'
    }).join('')
    select.replaceChildren(...visible.map((_,i)=>new Option('',String(i))))
    labelOptions()
    worst.disabled=!more
    best.disabled=!less
    choose(0)
  }

  best.onclick=()=>choose(0)
  worst.onclick=()=>choose(visible.length-1)
  mode.onchange=filter
  select.onchange=()=>choose(select.selectedIndex)
  get('replay').onclick=()=>{
    panel.close()
    replay(chosen)
  }
  document.getElementById('study').onclick=()=>{
    if(!visible) filter()
    openDialog('study-panel')
    panel.scrollTop=0
  }
}
