# CacheFlow 工程说明

目标是让阅读器在已知内存预算内利用局部性，并能解释任意一步的预测、等待和淘汰。独立引擎以章节索引为键。实际接入 ReadFree 时，仅复用预测器和请求池，其余缓存与生命周期沿用宿主实现。

## 从一次读取看数据流

```mermaid
flowchart LR
    A["read(i)"] --> B["AccessPolicy<br/>方向与深度"]
    A --> C{"ByteCache<br/>已命中？"}
    C -->|是| R["返回章节"]
    C -->|否| Q["RequestPool<br/>加入同键任务或排队"]
    S["save(i)"] -->|未命中| Q
    Q --> L["load(i, signal)"]
    L --> D["按字节尝试准入"]
    D --> R
    R -->|最新阅读位置| P["筛选相邻章"]
    B --> P
    P -->|低优先级| Q
```

新访问先接入当前章节的在途任务，再撤掉过期预读。交换这两步可能中断用户正在等的下载，接着又发起一次相同请求。较早的前台调用仍然可以收到自己的结果，只有最新一次读取可以安排下一轮预读。上游取消处理器也可能同步触发下一次读取，所以在撤销旧任务和安排新任务时都检查访问序号。

## 预测器

[AccessPolicy](../src/policy.js) 只观察已发生的访问。重复访问同一位置不会增加连续步数。

| 事件 | 决策 |
| --- | --- |
| 首次打开 | 尝试向前一章，超出边界时跳过 |
| 相邻同向 | 累计连续步数，根据加载与停留时间确定距离 |
| 跨过至少一章 | 方向清零，暂停预读 |
| 连续两次跳章后 | 需要两次同向相邻移动才恢复 |
| 首次折返 | 记住新方向，暂停一轮 |

上表描述独立的 `AccessPolicy`。自适应[引擎](../src/engine.js)还会记录最近 16 次位置变化，并用短期历史修正候选列表。连续读同一章不会重复记入这个窗口。`confidence` 是按连续步数计算的启发式分数，未用真实数据校准。

| 快照中的 `reason` | 触发条件和动作 |
| --- | --- |
| `known-reversal` | 折返方向上的下一章刚读过，尝试沿新方向准备一章 |
| `resumed-run` | 跳读后首次相邻移动，若近期曾在该方向连走至少两步，提前恢复一章 |
| `known-successor` | 跳回旧位置，窗口内每次离开该位置都去同一相邻章，尝试复用该方向 |
| `local-reuse` | 在熟悉的片段中来回读，截断到第一个陌生章节之前。连续同向走满三步后解除这一限制 |
| `in-flight-handoff` | 预测加载时间超过停留时间且剩余空间不足，允许最近的一章在途，供下一次读取直接加入 |

加载时间、停留时间和已完成内容的字节数分别以新样本权重 0.25 做指数移动平均。停留从最新前台结果可读算到下一次访问。连续访问时使用下列关系，样本不足时目标深度取 1。

```text
目标深度 = max(1, ceil(平均加载耗时 / max(1 ms, 平均停留时间)))
实际上限 = min(目标深度, 1 + floor(同向步数 / 2), maxLookahead)
```

引擎从近到远检查目标。先看缓存中的实际字节数，再查最近完成的 32 个不同章节的大小，最后用历史平均值估算。大小记录不保留正文。通常剩余空间不足就停止扩展。`in-flight-handoff` 允许单独能装下、但估计无法与当前章同时驻留的近邻先发起加载。完成时仍按实际字节数执行准入，若来得太早又放不下，该次预读可能白做。

当读者追上尚未完成的预读，且连续阅读只选中一个目标时，引擎可以在等待中提前启动下一章，预留当前章的估计空间。若前台加载失败，本轮额外的预读订阅也会撤销。固定双向对照始终尝试 `+1` 和 `-1`，也遵守实际缓存容量、去重、取消和总并发限制。

## API 约定

主入口提供 [CacheFlow、AccessPolicy、ByteCache 和 RequestPool](../src/index.d.ts)。独立的 [replay 入口](../src/replay.d.ts) 提供模拟和分析。运行环境需要 ES 模块、`AbortController`、`TextEncoder` 等标准接口。核心不依赖文件系统或 Node 专用模块。

| 构造选项 | 默认值 | 约定 |
| --- | --- | --- |
| `length` | 必填 | 正安全整数，同一实例只使用一个不可变内容版本 |
| `load(index, signal)` | 必填 | 可同步或异步，返回内容，接入网络时将池分配的信号传给底层请求 |
| `capacityBytes` | 4 MiB | 已准入的内容字节上限 |
| `sizeOf(value, index)` | 自动 | 字符串按 UTF-8，ArrayBuffer 和视图按 byteLength，空串和零长度缓冲区最低计 1 字节。其他类型需返回正安全整数 |
| `strategy` | `adaptive` | 也可设为 `fixed` 或 `demand` |
| `maxLookahead` | 2 | 自适应距离上限，0～8。设为 0 关闭所有预读 |
| `concurrency` | 4 | 物理并发上限，至少 1 |
| `speculativeLimit` | `max(1, concurrency − 1)` | 新的纯预读任务准入上限，允许为 0 |
| `now()` | `performance.now()` | 单调的毫秒时钟，测试可以注入 |

- `read(index, {signal}?)` 返回章节并移动阅读位置。索引从 0 开始。并发读取各自返回，调用者负责决定界面最后显示哪一章。
- `save(index, {signal}?)` 获取内容而不移动阅读位置，允许与阅读或预读共享加载。调用方自行决定存储路径、落盘格式和权限。
- `snapshot()` 给出访问位置、候选偏移、决策原因、缓存键、新发起的预读以及在途或排队的键。缓存键按最近使用在前排列。候选偏移可能超出章节边界，`prefetch` 记录筛选后本轮提交的实际目标。
- `stats()` 返回独立计数快照。`idle()` 等待当前任务完成。`close()` 拒绝后续请求，释放缓存并中止未完成任务。关闭后仍可读统计。
- 当上游忽略取消，结果会丢弃，但在底层结束前继续占用物理槽位。实际网络加载器应自行设置超时。多个订阅者收到同一份对象，调用方应当把对象当作只读数据。

## 不变量和复杂度

1. `usedBytes ≤ capacityBytes`。`ByteCache.put(key, value, bytes, protect, evictFirst)` 先尝试可选的 `evictFirst` 候选，再按 LRU 顺序选取。自适应策略优先淘汰尚未消费的预读。两轮都跳过受保护的当前章和优先级更高的近端预读，重复候选只计算一次。放不下就放弃整次写入，前台调用仍能收到结果。字节上限不包括 JS 对象开销、DOM、外部引用、请求中的数据或磁盘。
2. 一个活跃键仅对应一个可加入的任务。订阅者加入和离开都会更新任务优先级。最后一个订阅者退出时先释放键，再派发取消事件。详见[请求池的状态与事件](request-pool.zh-CN.md)。
3. 哈希表访问和 LRU 命中平均为 O(1)。淘汰时最坏扫描 O(n) 个驻留项，完整缓存快照也是 O(n)。对 q 个排队任务，插入、移除和改变优先级为 O(log q)。通知 k 个订阅者需要 O(k)。队列和外部订阅数量独立于内容字节预算。
4. `requests = hits + joined + misses` 仅覆盖前台读取。`joined` 表示加入尚未完成的加载。`loads` 统计取得执行槽位的任务，`aborted` 只计取得槽位后被取消的任务，排队中撤销的任务另计。`transferredBytes` 只统计成功完成的内容。
5. `prefetched = useful + wasted`。只计首次以预读身份提交并最终成功完成的任务，即使在排队期间被前台请求提权，归类也不变。`useful` 记录该结果第一次被读取或主动保存，不重复计数，也不能据此推断节省了等待。运行中的 `wasted` 可能减少。结束时仍未消费的已完成预读计为未用。ReadFree 另行统计目标章节未被访问的调用，详见[对照方式](../integrations/readfree/README.md)。

## 可复现实验

```js
import { compare, loadFrontier } from './src/replay.js'

const runs = await compare({
  trace: [0, 1, 2, 3, 10, 14, 15, 16],
  length: 20, capacityKiB: 256, latencyMs: 80, dwellMs: 120
})
console.table(runs.map(({ name, stats }) => ({ name, ...stats })))
const cap = 10
console.log(loadFrontier(runs).findLast(point => point.loads <= cap))
```

`replay` 运行单个策略，`compare` 分别构造三个独立的引擎。只有驱动程序持有轨迹。章节大小默认为 `32 + 8 × (index mod 7)` KiB，也可用 `sizeKiB` 指定固定大小。模拟加载按相同耗时独立完成，不模拟共享带宽和中止前传输的部分字节。

相同虚拟时刻的完成事件先于下一次访问。每次推进时钟后通过事件循环边界排空 Promise 回调。每一步在本章可读后停留指定时间，结束时记录快照。最多保留最近 128 个键，`cacheCount` 仍记录全部驻留项。P95 取等待时间升序排列后的第 `ceil(0.95 × 次数)` 项。最后一步结束时关闭引擎，仍在加载的任务计入中止。

`loadFrontier` 接受同一输入、不同策略的结果，按加载次数升序排列，同次数先取等待最短者。扫描时只保留让累计等待严格下降的点，相同加载与等待的策略合并。若预算为 B，取最后一个 `loads ≤ B` 的点。找不到这样的点说明没有可行方案。对 m 个策略耗时 O(m log m)。这一步在回放结束后执行，不会把未来信息反馈给预测器。

### 导入边界

| 输入 | 离线实验页 | 命令行 `--input` |
| --- | ---: | ---: |
| 单个 JSON 文件 | ≤ 2 MiB | ≤ 8 MiB |
| 访问次数 | 2～64 | 1～10,000 |
| 章节总数 | 1～512 | 1～1,000,000 |
| 容量 KiB | 96～1,024 | 1～1,048,576 |
| 加载 ms | 10～400 | 1～60,000 |
| 停留 ms | 10～600 | 0～600,000 |

[示例文件](../examples/trace.json) 使用 `schemaVersion: 1` 和 `chapterIndexBase: 0`。仅可导入一份轨迹，批量 JSON 数组用于分析。输入的名称和历史成绩均被丢弃。读者界面显示的章节号比内部索引大 1。

`--json` 包含逐步快照，长轨迹生成的完整结果可能超过 8 MiB。需要再次导入时，使用 `node bench/run.mjs --input examples/trace.json --trace-only` 或 `node bench/run.mjs --scenario mixed --trace-only` 导出紧凑输入。文件仍须满足目标环境的章节数、访问次数和参数边界。

## 验证

- `npm run check` 从源码验证核心行为、[独立评估](holdout-method.md)和已保存的浏览器报告。`npm run coverage` 只统计 `src/*.js`。修改算法后先检查 `dist/benchmarks.md` 和 `dist/holdout.json`，确认差异后用 `node tools/build.mjs --refresh-docs` 更新展示数据和报告。旧版基线保持冻结。
- `npm exec --yes --package=typescript@5.9.3 -- tsc -p test/tsconfig.json` 验证主入口、回放入口和预期的类型错误。首次运行需要下载编译器。
- 浏览器检查可选。在本地临时安装 `npm install --no-save --package-lock=false playwright@1.62.1` 后，运行 `npx playwright install chromium` 和 `npm run test:ui`。若使用已安装的 Edge，PowerShell 可设置 `$env:CF_BROWSER='msedge'` 并跳过 Chromium 下载。先用 `npm run build` 生成测试对象。测试在离线浏览器上下文运行，截图写入 `.tmp/views/`。
- 单元测试包含固定种子的调度参考模型、同步重入、迟到响应、共享主动保存、字节上限、前缀一致性及 729 种加载与等待分配的穷举对照。`npm run readfree` 另行验证隔离副本和本机 HTTP 服务。
