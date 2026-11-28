# PTY accepted-only reconciliation

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/control_pty_probe.py reconcile 120 40`
- 前置：`P0_ACCEPTED_ONLY=1`，runner 启动前写入 `pty-accepted-only` accepted 记录
- 操作：F4 启动真实 child；F11 打开确认框；`y` 确认 abandon

## 结果

| 检查 | 结果 |
|---|---|
| F11 确认框出现 | 是 |
| reconciliation 落盘 | `pty-accepted-only / abandon / pty-user / pty-reviewed` |
| 原 command 记录 | 仍为 `accepted`，未覆盖 |
| 同 commandId 再次 steer | `ProtocolError: command was reconciled; create a new command id` |
| `reconcile-runner-unexpected` | 未出现 |
| run 正常完成 | `P0_RUNNER_FINAL` |

证据文件：

- `2026-11-28-pty-reconcile.json`（汇总）
- `2026-11-28-pty-reconcile-commands.jsonl`
- `2026-11-28-pty-reconcile-reconciliations.jsonl`

## 边界

- F11 选择第一条 accepted 且未 reconciliation 的命令；没有候选时写 `reconcile-none`。
- 仍由用户显式确认；无自动 reconciliation。
- 仅本机 PTY 探针入口，不是产品 UI。
