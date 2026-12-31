# cacheflow-read-ahead

A byte-bounded read-ahead engine for a single reader and an immutable, indexed stream. Native ES modules, TypeScript declarations, Node.js 24 or newer. No runtime dependencies.

这个本地库包提供字节缓存、预读策略、共享请求池和虚拟时钟回放。完整实验页、基准测试和 ReadFree 接入脚本另附在源码包中。

## Install locally

```sh
npm install --offline ./cacheflow-read-ahead-0.2.0.tgz
```

Save the example as `demo.mjs` and run `node demo.mjs`.

```js
import { CacheFlow } from 'cacheflow-read-ahead'
import { compare, loadFrontier } from 'cacheflow-read-ahead/replay'

const chapters = ['Sea', 'Harbor', 'Lighthouse']
const stream = new CacheFlow({
  length: chapters.length,
  capacityBytes: 1024,
  load: index => chapters[index]
})
try {
  await stream.read(0)
  await stream.idle()
  console.log(await stream.read(1)) // Harbor
  console.log(stream.stats().hits) // 1
} finally {
  stream.close()
  await stream.idle()
}

const runs = await compare({length: 3, trace: [0, 1, 2]})
console.table(loadFrontier(runs))
```

## Usage notes

- Use zero-based chapter indices. Create a fresh instance when the book, source or revision changes. A single instance tracks one navigation cursor.
- `read(index, {signal})` moves the cursor. `save(index, {signal})` shares the same work without changing position. Both return content. The caller handles persistence.
- Forward the loader's `AbortSignal` to the underlying I/O. The last subscriber leaving cancels the shared task. A loader that ignores cancellation still occupies a slot until it settles.
- `capacityBytes` bounds retained payload bytes. Strings use UTF-8. Buffers and typed views use their byte length. For other values supply `sizeOf(value, index)` returning a positive safe integer. The cap excludes active requests, JavaScript overhead and external references.
- `snapshot()` exposes the current plan and cache. `stats()` returns counters. `close()` releases resident data and stops work. Await `idle()` to drain outstanding tasks.
- `compare` and `loadFrontier` use synthetic timings and sizes. They do not fetch your chapters. All strategy comparisons must use the same input.

使用数字索引，从 0 开始。每本书、每个内容版本和每个阅读位置各用一个实例。异步加载器要将 `signal` 传给实际请求。`save` 返回内容，落盘由应用管理。字节预算只约束驻留数据。关闭时先调用 `close()`，再等待 `idle()`。
