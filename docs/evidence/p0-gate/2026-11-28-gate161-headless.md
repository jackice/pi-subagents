# Gate 0.2.0 + Pi 1.6.1 headless

- 日期：2026-11-28
- 环境：Pi 1.6.1（`/tmp/p0-gate161` 独立 npm 安装）、Gate `@jackice/pi-approval-gate@0.2.0`、Node v25.9.0
- 探针：`probes/p0-gate/headless.mjs`（临时副本，Gate 路径指向 temp node_modules）
- 结论：**1.6.1 最小 headless 切片 PASS；R2/R3 仍未关闭**

## 1. 结果

| 检查 | 结果 |
|---|---|
| Gate 加载 | 1 个扩展，errors=[] |
| bash source | Gate `index.ts` |
| active/callable | 仅 `bash` |
| safe `printf P0_GATE_SAFE` | 执行成功，15ms |
| `rm -rf canaryDir` | deny，canary 存活，1ms |
| uv guard 包安装命令 | 阻断，1ms |
| 事件 | 3 次 `tool_execution_start`，只有安全命令实际执行 |

原始：`gate161-headless-2026-11-28.json`。

## 2. 未完成

- **R2/R3 未关闭**：SDK `createLocalShellOperations` 在 `signal.aborted` 检查后 `await fsAccess(cwd)` 再 `spawn`；取消仍可能在 gap 内启动命令。需要上游同步 pre-spawn hook。
- 未测 `!`/`user_bash`、TERM/KILL 后代、pending 队列泄漏、Gate 与父 TUI A/B。
- 该结果只关闭 P0-05 的“1.6.1 Gate headless 兼容”子项，P0-05 仍为 running。
