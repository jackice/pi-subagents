# 产品 run 命令：history / cancel / steer

- 日期：2026-11-28
- 范围：`/subagents history|cancel|steer`
- 状态：可用

## 实现

| 命令 | 行为 |
|---|---|
| `/subagents history` | Inspector overlay 显示最多 20 条 terminal run，含 agent/state/耗时/output 摘要 |
| `/subagents cancel <runId>` | 精确目标；TUI 确认后调用 service.cancel；terminal run 拒绝 |
| `/subagents steer <runId> <message>` | 仅 running/starting；调用 service.steer；错误明确 |
| 历史刷新 | 使用 live Inspector loader；1s 重新读取 service list |

## 验证

| 检查 | 结果 |
|---|---|
| 参数/格式化单测 | 2/2 pass |
| 真实 `/subagents history` PTY | PASS，overlay + Esc |
| 全量测试 | **115/115 pass** |
| 生产包 | 41.9 KB；`subagent tool: active` |

证据：

- `run-commands-tests-2026-11-28.txt`
- `real-history-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-run-commands-install-pty.json`

## 限制

- cancel/steer 已通过真实 TUI：reattach → steer → cancel 确认 → cancelled。
- history 只显示当前进程可见的 terminal run；跨进程依赖 RunStore 恢复。
- 无分页/过滤，最多 20 条；filter 可在 Inspector 内使用。
