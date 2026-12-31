import { compare as compareTrace } from '../src/replay.js'

const range = (start, count, delta=1) => Array.from({length:count},(_,i)=>start + i*delta)

export const scenarios = [
  {id:'mixed', name:'混合阅读', description:'顺读、跳章、回看，再继续顺读。',
    trace:[0,1,2,3,4,18,26,39,13,6,7,8,9,10,11,10,9,8,33,21,22,23,24,25]},
  {id:'sequential', name:'顺序阅读', description:'从第一章开始，连续读完 24 章。', trace:range(0,24)},
  {id:'jumps', name:'频繁跳章', description:'在目录中跨段查阅，偶尔连读相邻章节。',
    trace:[0,10,20,30,40,3,14,29,42,7,26,17,18,38,46,1,23,11,33,34,4,21,36,47]},
  {id:'reverse', name:'反向回看', description:'读到中段，逐章倒回，再向前读。',
    trace:[...range(11,9),...range(18,11,-1),...range(9,4)]},
  {id:'reread', name:'局部重读', description:'反复查阅同一小段，在两个位置之间切换。',
    trace:[2,3,4,3,2,3,4,3,2,24,25,26,25,24,25,24,25,26,2,3,4,3,2,3]},
  {id:'scatter', name:'分散查阅', description:'在相隔较远的位置来回切换，缺少稳定方向。',
    trace:[8,35,2,22,13,44,8,29,2,40,9,21,8,41,9,35,13,22,44,2,29,13,35,8]}
].map(item => Object.freeze({...item, length:48, trace:Object.freeze(item.trace)}))

export async function compare({scenario='mixed', ...options} = {}) {
  const selected = typeof scenario === 'string' ? scenarios.find(s=>s.id===scenario) : scenario
  if (!selected) throw new RangeError('Unknown scenario')
  return compareTrace({...options, trace:selected.trace, length:selected.length})
}
