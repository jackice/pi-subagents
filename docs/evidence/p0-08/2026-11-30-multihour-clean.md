# P0-08 同一次 2h run clean abort

- 日期：2026-11-30
- 场景：detached faux slow provider，绝对 2h deadline 后 abort
- 结果：

| 指标 | 结果 |
|---|---:|
| 实际窗口 | 7,504,721ms（约 2h5m） |
| 采样 | 12 个 |
| parent RSS | 139.2–139.7MiB |
| runner RSS | 141.5–143.2MiB |
| 活跃 lease | 1（首样本） |
| abort 后 5s lease | 0 |
| 残留进程 | 无 |

这次是**同一次 2h run 的 clean abort**；runner 在 abort 时仍活跃。long-task 的“多小时稳定性 + 清理”证据成立。仍是 faux provider，不是真实模型多小时任务。

证据：`multihour-clean-2h-2026-11-30.json`。
