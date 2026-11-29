# P0-08 2 小时长任务采样

- 日期：2026-11-30
- 场景：detached faux slow provider（`SLOW.repeat(12000)`）
- 窗口：约 2h1m（300s–7,301,951ms），19 个 5min 采样
- 结果：
  - parent RSS：135.9–136.6MiB，后段稳定
  - runner RSS：140.9–142.7MiB，无持续增长
  - 采样过程无 runner 退出
- 限制：用户时间窗口到达后手动停止 sampler/runner；**未取得 clean abort/lease cleanup 证据**。不能替代完整 long-task gate。

证据：`multihour-2h-2026-11-30.json`。
