# H5 性能复测（2026-12-03）

环境：macOS arm64 / Node 25.9.0，faux detached provider；脚本已修正为设置
`PI_SUBAGENTS_TEST_HOOKS=1`（此前缺该变量导致 serial100 等待真实 provider 超时）。

| 端点 | 结果 | 冻结预算对比 |
|---|---|---|
| serial100 | 100/100 成功，ready median **376.1 ms**，p95 **407.0 ms**，5s 后 leases=0，无残留 handle | 历史 331/354 ms，同量级 |
| concurrency n=1 | ready 368 ms，peak runner 180,576 KiB，cleanup leases=0/alive=0/fdDelta=1 | median<=450，p95<=500 |
| concurrency n=2 | ready 422 ms，peak sum 364,336 KiB，cleanup leases=0/alive=0/fdDelta=0 | median<=550，p95<=600 |
| concurrency n=4 | ready 521 ms，peak sum 766,416 KiB，cleanup leases=0/alive=0/fdDelta=0 | median<=650，p95<=700；fourPeakSum<=800,000 |
| long task 300s | 30 samples，307.6s，parent ~130 MiB，runner ~141 MiB，5s 后 leases=0/alive=0 | runner medianMax 200,000 KiB |
| long task 2h | 720 samples，7211.6s，parent 130.3/131.7/171.6 MiB（min/median/max），runner 133.5/135.5/173.7 MiB，5s 后 leases=0/alive=0 | runner max 173.7 MiB < 200 MiB |
| render | toolCard p95 0.0036 ms，inspector p95 0.1075 ms | 2 ms / 15 ms |

原始数据：`serial100.json`、`concurrency.json`、`long-task-300s.json`。
两小时长任务本轮已重跑：`long-task-2h.json`，无残留。
