# P0-08 2 小时长任务采样

- 日期：2026-11-30
- 场景：detached faux slow provider（`SLOW.repeat(12000)`）
- 窗口：约 2h1m（300s–7,301,951ms），19 个 5min 采样
- 结果：
  - parent RSS：135.9–136.6MiB，后段稳定
  - runner RSS：140.9–142.7MiB，无持续增长
  - 采样过程无 runner 退出
- 限制：用户时间窗口到达后手动停止 sampler/runner；**该 2h run 未取得 clean abort**。

补充：另一次 300s 活跃 runner 使用同一 slow provider 做 clean abort，结果 lease 0、无残留（`long-task-clean-abort-300s-2026-11-30.json`）。这验证了清理路径，但不是同一次 2h run。

证据：`multihour-2h-2026-11-30.json`。
