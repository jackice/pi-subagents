# F05 最终性能/生命周期证据

日期:2026-12-10
命令:`bun scripts/perf-hub.mjs`
环境:macOS arm64 / Node 25.9 / Pi 1.8.0

```json
{"width":120,"rows":30,"samples":100,"runs":100,"transcriptEntries":240,"runsRender":{"p50":0.33583299999999383,"p95":0.6729169999999982},"transcriptRender":{"p50":0.006957999999997355,"p95":0.011082999999999288},"lifecycle":{"cycles":100,"heapStart":3231177,"heapEnd":3231177,"heapDelta":0}}
```

判定:

- Runs warm P95 `0.673ms` ≤ 16ms。
- 240-record Transcript warm P95 `0.011ms` ≤ 16ms。
- 100 次 Hub open/close heap 采样无持续增长(`heapDelta=0`,未强制 GC)。
- 未包含 transcript open/subscription/resize 的 100 次资源追踪;该项仍为 F05 的残余风险,不由本文件豁免。
