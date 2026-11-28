# Pi 1.6.1 真实付费孤儿清理

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- model：`openai-codex/gpt-6-luna`
- 状态：自然完成与取消两条路径 PASS；不是完整 P0-01

## 1. 自然完成

| 项 | 值 |
|---|---|
| runId | `b5689e4b-09a8-4ce7-805c-3d284eb6d30e` |
| 子命令 | `nohup sleep 300 & echo $!; echo DONE` |
| orphan PID | `58280` |
| state | `succeeded` |
| error | `null` |
| orphan | 500ms 内死亡 |

证据：`pi161-orphan-finish-start-2026-11-28.txt`。

## 2. 取消

| 项 | 值 |
|---|---|
| runId | `4f7416b9-708d-48f0-800e-a0f862950d4b` |
| 子命令 | `nohup sleep 300 & echo $!; sleep 300` |
| orphan PID | `66133` |
| cancel 返回 | `cancelled` |
| state | `cancelled` |
| error | `null` |
| orphan | 500ms 内死亡 |

证据：`pi161-orphan-cancel-start-2026-11-28.txt`、`pi161-orphan-cancel-result-2026-11-28.txt`。

## 3. 结论

Pi 1.6.1 下 detached runner 的 process-group 清理路径可用。仍未覆盖：

- Gate R2/R3 spawn 竞态；
- A/C/D 性能基线；
- 1.6.1 下 resume/follow-up 组合；
- 独立 Reviewer。
