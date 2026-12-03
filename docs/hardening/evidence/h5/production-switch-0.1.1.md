# 生产替换到 @jackice/pi-subagents@0.1.1（2026-12-03）

## 前提

- 无活动 runner：`pgrep detached-runner` 为空，`subagents/runtime/capacity` 无 slot，无 `transaction.lock`。
- Gate 仍为已安装 0.2.0；pi-ui 0.9.3、pi-tool-ui 1.2.6 未变。

## 备份

`/Users/jackice/.pi/agent/backups/pi-subagents-0.1.1-pre-20261203-174225/`

| 内容 | 路径 |
|---|---|
| 旧包 | `pi-subagents/`（0.1.0） |
| npm 清单 | `npm/package.json`、`npm/package-lock.json` |
| Runtime 状态 | `subagents-state/`（runs/runtime/sessions/settings） |

## 安装

```bash
cd ~/.pi/agent/npm
npm install @jackice/pi-subagents@0.1.1 --no-audit --no-fund
```

结果：`@jackice/pi-subagents` 0.1.1；`package.json` 范围 `^0.1.1`；其余自维护包版本不变。

## 生产校验

1. 工具快照（真实 production agentDir）：

```json
{"errors":[],"hasTask":true,"hasSubagent":false,
 "taskSource":"/Users/jackice/.pi/agent/npm/node_modules/@jackice/pi-subagents/bundle/index.js"}
```

2. 真实 `pi --print` + faux provider：`task.list` 执行后输出 `PROD_TASK_LIST_OK`。
3. 真实 TUI `/subagents`：输出 `Usage: /subagents ...`（status/inspect/list/dashboard/history/confirm/resume/cancel/steer），随后 `/quit` 正常。

## 回滚

1. 停止所有 Pi/runner；
2. `rm -rf ~/.pi/agent/npm/node_modules/@jackice/pi-subagents`；
3. 从备份恢复 `pi-subagents/` 到原路径，并恢复 `npm/package.json`、`npm/package-lock.json`；
4. 恢复 `subagents-state/`（如切换后未产生需保留的新记录）；
5. 重启 Pi，确认 `/subagents list` 与 `task` 工具。
