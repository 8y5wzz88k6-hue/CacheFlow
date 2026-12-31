# CacheFlow

**Adaptive chapter read-ahead with a replayable experiment.** JavaScript modules, TypeScript declarations, no runtime dependencies.

[中文](README.md) · [Engine](src/engine.js) · [Library guide](docs/library.md) · [Replay](src/replay.js) · [Reader integration](integrations/readfree/README.md)

A reader jumps to chapter 40. Fetch 39 and 41, pick one direction, or wait for the next action? CacheFlow makes that choice using past navigation, measured load time, dwell time and a byte budget. Replay a trace to see exactly which requests were useful and which chapters disappeared from the cache.

![Three strategies run on the same trace. The highlighted step shows a directory jump and its resident chapters.](docs/lab.png)

## Run it locally

From the source tree, use Node.js 24. No install step is required.

```sh
npm run build
npm run lab
```

Visit [the local lab](http://127.0.0.1:4077/lab/) or open `dist/CacheFlow-Lab.html` offline. The UI is in Chinese. If you have the packaged ZIP, the HTML file is already built.

- Open **全部指标** on the default trace. Change the load budget to 21, 26 and 38. The fastest feasible strategy changes from on-demand to adaptive to fixed bidirectional. This is a retrospective comparison.
- Open **版本对照**, select **书签回访** (bookmark revisits), then **用时增加最多** and **复算并回放**. Inspect steps 23–26 to see how a prefetch can evict the very next chapter needed.
- Import [a sample trace](examples/trace.json) with **导入实验**. UI chapter numbers start at one. JSON indices start at zero. The lab ignores saved scores and reruns all three policies.

## What changed in v0.2.0

The engine keeps a bounded history of cursor changes and sizes. It can recognize a recent turn, resume a run after directory jumps and begin the next read-ahead while a foreground reader waits for a prefetch. Admission considers unused speculative entries before ordinary LRU. The byte limit covers resident payloads only.

On **56 synthetic traces × 12 parameter profiles**, v0.2.0 completed 32,256 foreground reads. Total wait fell in 351 cases, stayed equal in 317 and rose in four. The four regressions involved bookmark revisits with 112 KiB of cache.

| Aggregate | v0.1.0 | v0.2.0 |
| --- | ---: | ---: |
| Foreground wait | 2,315,255 ms | 2,176,015 ms |
| Loads started | 30,667 | 31,657 |
| Completed but unused read-ahead | 89,560 KiB | 112,320 KiB |
| Aborted loads | 1,639 | 2,220 |
| Pooled P95 wait | 190 ms | 190 ms |

Against the previous adaptive policy, **6.01% less wait** costs 3.23% more starts and 25.41% more unused data. Against fixed bidirectional read-ahead, wait is 1.91% higher with 40.59% fewer starts. Virtual time excludes bandwidth contention, partial downloads and rendering. See the [study design and regressions](docs/holdout-method.md), [generator](bench/holdout.mjs) and [frozen baseline](bench/holdout-baseline.json).

## A real reader, controlled inputs

An isolated integration with [ReadFree](https://github.com/8y5wzz88k6-hue/ReadFree/tree/6f2b57825bfd527331a550064afcfcec8589ce22) reuses the navigation policy in the browser and the shared request pool on the server. The host retains its chapter cache, DOM and storage.

In 90 headless Edge sessions with synthetic chapters, five directory visits used 6 loads instead of the original 14. Eight sequential visits still used 9. After two jumps followed by five next-chapter clicks, recognizing button direction reduced mean session wait from 281.3 to 233.1 ms at 10 loads. The upstream reader was faster on that sequence at 184.2 ms with 13 loads. [Measurement report](integrations/readfree/browser-report.md) · [Raw results](integrations/readfree/browser-results.json)

## Reproduce

```sh
npm run check
npm run coverage
npm run holdout
node bench/run.mjs --scenario mixed --trace-only
node bench/run.mjs --input examples/trace.json --csv
npm run package:local
```

`check` runs tests, a demo, reference benchmarks, validation of saved browser measurements and a fresh build. The build checks the tables and the embedded replay data. `package:local` also requires Git with `git archive --mtime` support. It checks relative links and installs the tarball offline in a fresh project to verify both exports. It writes a source ZIP, a local library tarball and SHA-256 checksums under `dist/`.

Optional checks use Playwright for `npm run test:ui`, a pinned local ReadFree checkout for `npm run readfree`, or both for `npm run readfree:browser`. See the [engineering notes](docs/design.md) for setup.
