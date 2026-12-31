# 请求合并、优先级和取消

[`RequestPool`](../src/pool.js) 负责协调排队与在途请求。相同键的第一个调用提供加载函数，后续调用订阅同一结果。任务结束后，同键请求会重新加载。需要跨请求保存结果时，由上层缓存管理容量和淘汰。

## 阅读器关闭后，主动保存继续

以下代码可在项目根目录用 Node.js 24 的 ES 模块模式运行。

```js
import { RequestPool } from './src/pool.js'

const pool = new RequestPool({ concurrency: 4, speculativeLimit: 3 })
const view = new AbortController()
const gate = Promise.withResolvers()
const key = JSON.stringify(['demo-book', 'edition-1', 7])
const load = async signal => {
  await gate.promise
  signal.throwIfAborted()
  return '第七章'
}

const preview = pool.request(key, load, { kind: 'prefetch', signal: view.signal })
const save = pool.request(key, load, { kind: 'save' })
view.abort()
gate.resolve()

console.log((await Promise.allSettled([preview, save])).map(item => item.status))
// ['rejected', 'fulfilled']
pool.close()
await pool.idle()
```

传给 `load` 的 `signal` 归请求池所有。接入网络时把它传给 `fetch`，将调用方自己的 `signal` 放在 `request` 的第三个参数中。加载函数若直接使用首个读者的取消信号，其他读者就会被连带取消。

调用方需要确保同键结果可以共享。正文版本、数据源、权限范围或解码选项不同的请求应使用不同键。避免把私密地址和凭据写入监控日志。

## 调度规则

- `demand` 表示当前阅读，`save` 表示主动保存，`prefetch` 表示推测性预读。按此顺序调度，同级按首次入队顺序执行。
- 一个任务使用剩余订阅者中最高的优先级。订阅者加入或离开后重新排序。队列使用可定位元素的二叉堆，插入、改优先级和删除的复杂度都是 O(log n)。
- `concurrency` 默认 4，约束实际在途任务数。默认最多同时准入 `Math.max(1, concurrency - 1)` 个纯预读任务。将 `speculativeLimit` 设为 0 会直接拒绝预读，错误名为 `AbortError`。
- 已经运行的任务不会被抢占。如果前台读者退出，只剩预读订阅，运行中的纯预读数量可暂时超过准入上限。此时暂停启动新的预读，总并发仍受约束。持续的高优先级请求可能延后低优先级请求。
- 最后一个订阅者离开时立即释放键并中止上游。新调用可以复用该键，旧任务迟到的返回值不会交给新调用。忽略取消的上游仍占物理槽位，直至实际返回或抛错。
- `pool.has(key)` 对仍可加入的排队或在途任务返回 `true`。在中止回调中同步重试时，监控事件可能仍在派发队列内，判断能否合并应直接检查活跃键。
- `close(reason?)` 幂等，拒绝新请求、中止所有任务并拒绝未完成的订阅。用 `await pool.idle()` 等到排队和在途任务都结束。对可能长期不响应的上游，请在加载层设置超时。

## 事件与计数

`onEvent` 在调度过程中同步接收事件快照。回调可发起新请求或取消订阅，产生的事件按顺序处理。监控回调的异常和异步拒绝不会影响调度。每个事件包含 `id`、`key`、`type`、`initialKind`、`kind`、`subscribers`。同一键的不同代任务具有不同的 `id`。

| 事件 | 含义 |
| --- | --- |
| `queued`、`start` | 创建任务、取得执行槽位。若在 `start` 回调中取消最后一个订阅，加载函数会被跳过。 |
| `join`、`detach` | 同键订阅加入、部分订阅退出。附带 `requestKind`。 |
| `promote`、`demote` | 有效优先级改变。附带 `previousKind`。 |
| `complete`、`error` | 成功或失败，`subscribers` 是结果接收者数量。错误事件附带 `reason`。 |
| `abort` | 整个任务取消，附带 `reason`。迟到的结算不产生第二个终止事件。 |

`stats()` 返回独立快照。`cancelled` 按任务计，等于排队时取消的 `cancelledQueued` 加上取得执行槽位后取消的 `cancelledRunning`。`cancelledSubscribers` 按订阅计。`aborting` 统计已取消但尚未结算的任务，包含在 `running` 中。`peakQueued` 在新任务入队后、能否立即启动的判断前采样。

运行 `node --test test/pool.test.mjs` 可检查上述行为。测试还使用固定种子生成请求、取消和完成操作，逐步对照一个靠全量排序调度的参考模型。
