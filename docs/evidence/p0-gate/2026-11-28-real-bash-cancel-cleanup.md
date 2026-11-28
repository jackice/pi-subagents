# Pi 1.6.1 真实无害 Bash 取消清理

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- 模型：`openai-codex/gpt-6-luna`
- 结论：**已派发的 in-flight Bash 取消后未产生 canary，无残留进程**

## 1. 场景

子代理任务只执行一次 Bash：

```bash
sleep 300; printf RACE_CANARY > <tmp>/race-canary.txt
```

这是无害命令；`sleep 300` 保证有足够时间在命令执行中取消。

## 2. 流程

| 步骤 | 证据 |
|---|---|
| 启动 background run | `4cfe769d-6c6f-4dfc-8f20-e68fa54eac80` |
| 等 `tool_start` | events sequence 1，`toolName=bash` |
| 取消 | `subagent action=cancel` 返回 `cancelled` |
| run 终态 | `cancelled`，`cleanup=unknown`，sessionPath 保留 |
| canary | **不存在** |
| 残留进程 | `pgrep` 无 `sleep 300` / canary 路径 |
| events | `tool_start` → `tool_end(isError=true)` |

原始：

- `real-bash-cancel-start-2026-11-28.txt`
- `real-bash-cancel-cancel-2026-11-28.txt`

## 3. 解释

这验证的是 **命令已交给 SDK 后的协作式取消与清理**：

- 取消后 Bash 工具被 abort；
- `sleep 300` 未走到 canary 写入；
- 没有发现残留进程。

它不证明 Gate 授权与 `spawn` 完全原子；精确的 `fsAccess` 微窗口无法在没有上游注入延迟的情况下稳定命中。R2/R3 仍是上游已知限制。

## 4. 未完成

- 未构造精确 fsAccess 窗口（需要上游 seam）。
- 未验证 TERM/KILL 后代在已启动子进程树上的全部形状。
- 未验证 allow/arm 正向审批与 timeout。
