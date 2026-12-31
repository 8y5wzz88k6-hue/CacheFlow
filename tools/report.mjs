import {defaults, capacities, delays, dwells, paired} from '../bench/suite.mjs'
import {loadFrontier} from '../src/replay.js'

export function markdown(reports,grid,previous) {
  const {capacityKiB,latencyMs,dwellMs}=defaults
  const summary = reports.map(({scenario,runs})=>{
    const waits=runs.map(r=>r.stats.totalWaitMs)
    const [,fixed,adaptive] = runs.map(r=>r.stats)
    return '| '+[scenario.name,...waits, fixed.loads, adaptive.loads, fixed.wastedKiB, adaptive.wastedKiB].join(' | ')+' |'
  })
  const metric={loads:'启动加载次数',totalWaitMs:'累计等待时间（ms）',wastedKiB:'未用预读量（KiB）',aborted:'中止次数'}
  const pairedResults=paired(grid).map(({metric:key,less,equal,more})=>
    '| '+[metric[key],less,equal,more].join(' | ')+' |')
  const labels = {adaptive:'CacheFlow',fixed:'双向预读',demand:'按需加载'}
  const ranges = reports.flatMap(({scenario,runs})=>{
    const points = loadFrontier(runs)
    return points.map(({loads,waitMs,strategies},i)=>{
      const end = points[i+1]?.loads
      const interval = !end ? loads+' 及以上' : end===loads+1 ? loads : loads+'～'+(end-1)
      return '| '+[scenario.name,interval,strategies.map(id=>labels[id]).join(' / '),loads,waitMs].join(' | ')+' |'
    })
  })
  const output=[
    '# 预读实验记录','',
    '用 `node tools/build.mjs` 重新生成本报告和原始 CSV。以下数值由 CacheFlow 引擎在虚拟时钟上执行得出。所有轨迹均为合成输入，不包含真实书籍或个人行为。','',
    '## 默认参数','',
    '每条轨迹访问 24 次。三种策略分别从空缓存开始，容量 '+capacityKiB+' KiB，单次加载 '+latencyMs+' ms，可读后停留 '+dwellMs+' ms。等待时间单位为 ms，未用数据量单位为 KiB。','',
    '| 轨迹 | 按需等待 | 双向等待 | 自适应等待 | 双向加载 | 自适应加载 | 双向未用 | 自适应未用 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...summary,'',
    '## 加载次数受限时如何选','',
    '在默认参数下，给整条轨迹设置启动加载的次数上限。在满足上限的已完成实验中，先选累计等待最短的策略，等时再选加载更少的。两项均相同则并列。低于表中第一个区间时没有可用方案。这个比较使用整段回放结果，不能提前预测下一位读者的行为。','',
    '| 轨迹 | 上限区间（次） | 选择 | 实际加载（次） | 累计等待（ms） |',
    '| --- | ---: | --- | ---: | ---: |',...ranges,'',
    '## 参数敏感性','',
    '遍历 '+reports.length+' 条轨迹、'+capacities.join(' / ')+' KiB 的容量、'+delays.join(' / ')+' ms 的加载延迟、'+dwells.join(' / ')+' ms 的停留时间，共 '+grid.length+' 组输入，每组各运行三种策略。表中统计自适应策略相对固定双向预读的结果。','',
    '| 指标 | 减少 | 持平 | 增加 |','| --- | ---: | ---: | ---: |',...pairedResults,'',
    '## 与 v0.1.0 对照','',
    '下面把当前自适应策略与[旧版记录](../bench/sweep-v0.1.0.csv)逐组配对。前两列数据是全部 162 组的总量，后三列是组数。构建时还会核对按需与固定双向两种策略的结果是否保持一致。','',
    '| 指标 | v0.1.0 | 当前版 | 减少 | 持平 | 增加 |','| --- | ---: | ---: | ---: | ---: | ---: |',
    ...previous.map(([key,...values])=>'| '+[metric[key],...values].join(' | ')+' |'),'',
    '这 162 组用于开发和调整策略。另有 [672 组独立合成对照](../docs/holdout-method.md)，用于检验未参与调参的轨迹。两组结果分开报告。','',
    '## 怎么理解','',
    '- 固定双向预读会更积极地加载相邻章节。它在部分轨迹中能降低等待，代价是更多未使用的加载。跳转后自适应策略宁愿等到方向明确再预读。',
    '- 如果几乎从不访问相邻章节，按需加载通常更节省资源。如果切换时的等待最重要，应结合等待时间和 P95 一起评估。',
    '- 这是一组固定网格上的对照，不代表用户分布。每条轨迹只执行一次即可重现相同事件序列。实验没有对网络共享带宽、真实磁盘延迟、外部服务限流或取消前已接收的部分字节建模。',
    '- 逐步结果以每次停留结束为快照。已完成的预读首次服务真实访问时记为有效，直到结束也未服务访问的计入未用量。结束时仍在途的任务随会话关闭而中止。',
    ''
  ]
  return output.join('\n')
}
