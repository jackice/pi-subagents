# 生产替换：移除 pi-subagents@0.90.0 并安装产品 shell

- 日期：2026-11-28
- 授权：用户明确允许先移除 0.90.0
- 范围：仅产品 admin shell（reconcile/doctor/cleanup/status/inspect）；完整 subagent runtime 未实现

## 备份

```text
/Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339
```

包含：

- `settings.json`（移除前）
- `agents/`（7 个 agent 文件）
- `pi-subagents-state/`
- `package/`（完整 `pi-subagents@0.90.0` 包目录）
- `pi-list-before.txt`

## 执行

```bash
pi remove npm:pi-subagents
mkdir -p ~/.pi/agent/packages
tar -xzf pi-subagents-0.0.0-p0.1.tgz -C <tmp>
cp -R <tmp>/package ~/.pi/agent/packages/pi-subagents-0.0.0-p0.1
pi install ~/.pi/agent/packages/pi-subagents-0.0.0-p0.1
```

## 结果

| 检查 | 结果 |
|---|---|
| 旧包目录 | 已删除 |
| `settings.packages` | 不再包含 `npm:pi-subagents` |
| 候选目录 | `packages/pi-subagents-0.0.0-p0.1` |
| 候选版本 | `0.0.0-p0.1` |
| 真实 Pi 1.6.1 PTY | `/subagents` 显示 `Usage: /subagents reconcile`，退出 0 |
| `settings.subagents` | 保留 `agentOverrides/defaultModel/defaultThinking/modelScope` |

证据：

- `2026-11-28-production-list.txt`
- `2026-11-28-production-install-pty.json`

## 已知退化

- 不再提供旧包的 `subagent` 工具、后台/前台运行、agent 发现、workflow/SDD 集成。
- `agents/` 和 `settings.subagents` 仍保留，但当前候选没有读取它们。
- 这是用户授权的提前替换，不是 P0/G0 gate 通过，也不是完整迁移。

## 回滚

```bash
pi remove packages/pi-subagents-0.0.0-p0.1
cp /Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339/settings.json ~/.pi/agent/settings.json
pi install npm:pi-subagents@0.90.0
```

若 `pi install npm:pi-subagents@0.90.0` 无法获取原版本，可从 `/Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339/package` 恢复目录后 `pi install /Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339/package`。
