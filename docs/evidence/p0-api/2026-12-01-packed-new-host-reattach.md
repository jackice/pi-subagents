# P0-07 new-host reattach

- 日期：2026-12-01
- 状态：**PASS**

## 场景

Host A：

- 通过 facade spawn 一个 slow background run；
- 写完 runId 后直接退出，不 dispose session（避免 stale ctx 把 run 标 failed）；
- detached runner 继续运行。

Host B：

- 同一 agentDir 启动；
- `PI_SUBAGENTS_TEST_SKIP_AUTO_REATTACH=1`，不自动接管；
- 产品恢复 run 为 interrupted/no-handle；
- packed 第二扩展调用 `reattach`；
- 再 `cancel` + `wait`。

## 结果

| 项 | 结果 |
|---|---|
| runId | `b7ff78df-…` |
| reattach | ok |
| reattach state | `running` |
| cancel | `cancelled` |
| wait | `cancelled` |
| error | null |
| endedAt | null |

这次不是同 host no-op：Host B 的 service 中没有该 run 的 handle，reattach 实际接入了 detached runner。

证据：`packed-new-host-reattach-2026-12-01.json`
