# 生产替换 Gate 0.2.1（2026-12-03）

## 备份

`/Users/jackice/.pi/agent/backups/pi-approval-gate-0.2.1-pre-20261203-180142/`

| 内容 | 路径 |
|---|---|
| 旧 Gate | `pi-approval-gate/`（0.2.0） |
| npm 清单 | `npm/package.json`、`npm/package-lock.json` |

## 安装

```bash
cd ~/.pi/agent/npm
npm install @jackice/pi-approval-gate@0.2.1 --no-audit --no-fund
```

结果：生产 Gate **0.2.1**，`package.json` 范围 `^0.2.1`；安装后的 `index.ts`
在 bash 与 user_bash 两处都有 `ctx.mode !== "tui" || !ctx.hasUI` 的 deny 守卫。

## 校验

### Headless（真实 production agentDir）

- 安全命令 `printf GATE_SAFE > <file>`：文件写入，执行成功。
- 危险命令 `rm -rf <canary>`：canary 保留；session toolResult 为
  `isError=true`，文本 `Blocked by approval gate (deny); command was not executed.`
- 无审批弹窗/队列。

### 父 TUI（真实 production TUI + faux provider）

- 安全命令：`GATE_AFTER`，文件写入，执行成功。
- 危险命令：出现真实审批对话框（`Risk: HIGH`、`Allow once` / `Deny`）；
  按 Esc 后 canary 仍在，命令未执行。

## 回滚

停止 Pi → 删除生产 Gate 目录 → 恢复备份的 `pi-approval-gate/` 与 `npm/package*.json` → 重启。
