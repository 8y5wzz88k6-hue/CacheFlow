# CacheFlow

**阅读器的自适应预读引擎与离线实验室** · v0.2.0 · JavaScript ESM · TypeScript 声明 · 零运行时依赖

[English](README.en.md) · [设计与 API](docs/design.md) · [请求调度](docs/request-pool.zh-CN.md) · [独立评估](docs/holdout-method.md) · [ReadFree 接入](integrations/readfree/README.md)

读者刚从目录跳到第 40 章。要提前加载第 39 章、第 41 章，还是等下一次操作？CacheFlow 从已经发生的访问、加载耗时、停留时间和可用空间里找线索。实验室能回放同一段阅读过程，逐步查看每个决定省了多少等待，又多加载了多少内容。

![同一段阅读轨迹下的三种策略。第八步从目录跳转，右侧显示缓存、等待时间和本轮预读。](docs/lab.png)

## 先试一次

拿到完整 ZIP 后解压，直接打开 `dist/CacheFlow-Lab.html`。单文件可断网使用，Windows 也可双击 `Start-Lab.cmd`。从源码运行需要 Node.js 24，无需安装依赖。

```sh
npm run build
npm run lab
```

打开[本机实验页](http://127.0.0.1:4077/lab/)，用 `Ctrl+C` 停止服务。

1. **试一次取舍。** 在「混合阅读」打开「全部指标」，把加载上限依次调到 21、26、38 次。按需、CacheFlow 和双向预读依次成为满足预算且等待最短的选择。这个筛选只使用已经跑完的结果。
2. **找一次失败。** 打开「版本对照」，选择「书签回访」和「用时增加最多」，点击「复算并回放」。观察第 23～26 步，前面准备好的章节挤掉了马上又要看的那一章。新版比旧版多等 165 ms。
3. **换自己的数据。** 输入章节序列或导入[样例 JSON](examples/trace.json)。页面从 1 开始编号，JSON 与 API 从 0 开始。导入只读取数字轨迹和参数，三种策略都会重新计算。导出的文件含访问顺序，分享前请检查。

## 预读到底值不值

默认混合阅读共 24 次访问，缓存 256 KiB，单次加载 80 ms，章节可读后停留 120 ms。三种策略都从空缓存出发，使用同一个虚拟时钟模型。

| 策略 | 累计等待 | 启动加载 | 命中率 | 已完成却未用的预读 |
| --- | ---: | ---: | ---: | ---: |
| 按需加载 | 1,680 ms | 21 | 12.5% | 0 KiB |
| CacheFlow | 800 ms | 26 | 58.3% | 248 KiB |
| 固定双向 | 640 ms | 38 | 66.7% | 1,048 KiB |

在这条轨迹上，CacheFlow 比按需少等 880 ms，比双向少启动 12 次加载。预算放宽到 38 次时，双向还能少等 160 ms。[完整参数扫描](docs/benchmarks.md)覆盖 6 条轨迹和 27 组参数，CacheFlow 相比双向有 138 组加载更少，67 组等待更长。

### v0.2.0 与 v0.1.0

本次调整了折返、重复跳读和追上预读时的调度。另用 56 条预先生成的合成轨迹，每条跑 12 组参数，独立比较两版自适应策略。每个版本共访问 32,256 次。

| 672 组汇总 | v0.1.0 | v0.2.0 | 变化 |
| --- | ---: | ---: | ---: |
| 累计等待 | 2,315,255 ms | 2,176,015 ms | −6.01% |
| 启动加载 | 30,667 | 31,657 | +3.23% |
| 未用预读 | 89,560 KiB | 112,320 KiB | +25.41% |
| 中止 | 1,639 | 2,220 | +35.45% |
| 全部访问 P95 | 190 ms | 190 ms | 持平 |

**351 组等待缩短，317 组持平，4 组变长。** 反向回看 `backward-7` 最多少等 2,750 ms。四次回退都出现在缓存只有 112 KiB 的书签回访中。若与固定双向比较，新版总等待多 1.91%，加载少 40.59%。模拟不包含带宽竞争或取消前已传输的部分字节，结果不能直接外推到真实用户。

[评估方法与全部回退案例](docs/holdout-method.md) · [历史对照数据](bench/holdout-baseline.json) · [评估代码](bench/holdout.mjs)

<details>
<summary>查看版本对照页与复算方式</summary>

![版本对照页展示书签回访的统计和最慢的回退样本](docs/study.png)

每组都可单独回放。页面从冻结记录读取旧版数据，用当前引擎复算等待、加载、未用预读量和中止次数。调整参数会退出原样本核对。从旧版源码复现历史记录的办法见[独立评估](docs/holdout-method.md)。

</details>

## 在 ReadFree 里验证

[ReadFree v1.0.0-rc.4](https://github.com/8y5wzz88k6-hue/ReadFree/tree/6f2b57825bfd527331a550064afcfcec8589ce22) 的试验副本复用两部分。浏览器端结合 `AccessPolicy`、滚动和翻章按钮选择相邻章。服务端用 `RequestPool` 合并同章请求，最后一个订阅离开时才取消上游。原有 DOM、书库和正文缓存仍由 ReadFree 管理。

下表来自无界面 Edge 中的真实阅读器和 CSS，使用合成章节和受控加载器。五类操作、三个版本、六轮交叉测量，共 90 段会话。

| 场景与指标 | ReadFree 原版 | 初次接入 | 当前接入 |
| --- | ---: | ---: | ---: |
| 目录跳读 5 章，加载次数 | 14 | 6 | 6 |
| 顺读 8 章，加载次数 | 9 | 9 | 9 |
| 两次跳转后连按 5 次下一章，加载次数 | 13 | 10 | 10 |
| 同一段操作的平均累计等待 | 184.2 ms | 281.3 ms | 233.1 ms |

识别明确的翻章方向后，当前接入比初次接入少等 48.2 ms。原版在跳转后会提前准备两个方向，连续点击时仍更快。另一次本地 HTTP 测试中，三个客户端断开后，尚未收到取消信号的模拟上游请求由 3 个降到 0 个。

[浏览器测量与局限](integrations/readfree/browser-report.md) · [隔离复现和接入步骤](integrations/readfree/README.md)

## 在自己的程序中使用

```js
import { CacheFlow } from './src/index.js'

const book = new CacheFlow({
  length: 120,
  capacityBytes: 4 * 1024 * 1024,
  async load(index, signal) {
    const response = await fetch('/chapters/' + index, { signal })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response.text()
  }
})

try {
  console.log(await book.read(0))
  console.log(book.snapshot())
  console.log(await book.read(1))
} finally {
  book.close()
  await book.idle()
}
```

这个浏览器示例假定站点提供章节接口。运行 `npm run demo` 可试用[离线示例](examples/reader.mjs)。每个实例对应一个不可变内容版本和一个阅读位置。换书或换源时关闭旧实例。`save()` 可以和阅读共享加载，写入磁盘由调用方负责。

- [字节缓存](src/cache.js)先计算完整淘汰方案，跳过受保护的章节，空间不足时保留原缓存。上限仅约束驻留内容字节。
- [请求池](src/pool.js)用带索引的二叉堆安排前台、主动保存和预读任务，支持同键合并、动态提权与独立取消。
- [引擎](src/engine.js)用最近 16 次位置变化处理局部折返和重复访问，用近期的章节大小估算空间。预测时看不到未来轨迹。
- [回放器](src/replay.js)把同一引擎接到虚拟时钟和模拟加载器，逐步记录状态，计算等待时间和加载次数的帕累托前沿。

## 复现实验与打包

```sh
npm run check
npm run coverage
npm run holdout
node bench/run.mjs --input examples/trace.json --csv
node bench/run.mjs --scenario mixed --trace-only
npm run package:local
```

`npm run check` 运行单元测试、示例、默认对照、浏览器记录校验和构建。构建会检查参考报告与版本对照数据。`dist/benchmark.json` 保存 18 次默认回放，`sweep.csv` 包含 486 次参数扫描，`holdout.json` 保存独立评估的逐组结果。`--trace-only` 导出可以再次导入的紧凑输入。

- [工程验证](docs/design.md)给出 TypeScript 和离线浏览器检查命令。`npm run test:ui` 需要 Playwright，会在浏览器中重新执行全部 672 组新版实验。
- `npm run readfree` 需要本地固定提交的 ReadFree 仓库。`npm run readfree:browser` 还需 Playwright 和浏览器。脚本在隔离副本中运行。
- `npm run package:local` 需要支持 `git archive --mtime` 的 Git。它先运行 `check`，再检查归档内的文档链接，在临时项目中离线安装库包并验证两个入口。通过后写入 `dist/CacheFlow-0.2.0.zip`、`dist/cacheflow-read-ahead-0.2.0.tgz` 和 `dist/SHA256SUMS.txt`。归档不含 ReadFree 程序或个人书库，不会发布到 npm。

在另一项目里运行 `npm install --offline ./cacheflow-read-ahead-0.2.0.tgz` 即可安装本地库包。参见[库包用法](docs/library.md)。
