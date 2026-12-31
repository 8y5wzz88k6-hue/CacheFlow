// An entirely local loader. A network loader would pass signal to fetch().
import { setTimeout as delay } from 'node:timers/promises'
import { CacheFlow } from '../src/index.js'

const chapters = ['海风', '航标', '夜航', '归港', '灯塔', '潮汐', '清晨']
const stream = new CacheFlow({
  length: chapters.length, capacityBytes: 24, maxLookahead: 1,
  async load(index, signal) {
    await delay(15, undefined, {signal})
    return chapters[index]
  }
})

try {
  for (const chapter of [0,1,2,6,5]) {
    const title = await stream.read(chapter)
    const {cache, prefetch} = stream.snapshot()
    console.log('Read',chapter+1,title,'· memory',cache.map(n=>n+1),'· prefetch',prefetch.map(n=>n+1))
    await delay(24)
  }
  await stream.idle()
  const {requests, hits, loads, peakBytes} = stream.stats()
  console.log({requests, hits, loads, peakBytes})
} finally {
  stream.close()
  await stream.idle()
}
