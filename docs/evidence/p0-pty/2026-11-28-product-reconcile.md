# 产品侧 `/subagents reconcile` PTY 验证

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/product_reconcile_probe.py 120 40`
- 扩展：仓库根 `index.ts`，真实 Pi 1.6.1，`--no-extensions -e index.ts`
- 前置：隔离 agentDir 和临时 `commands.jsonl`，写入 `product-accepted` accepted-only 记录

## 操作

直接指定命令：

```text
/subagents reconcile product-accepted --journal <tmp>/commands.jsonl --reason pty-product
```

候选列表：

```text
/subagents reconcile --list --journal <tmp>/commands.jsonl
```

选择器与确认框均默认选中第一项，发送 Enter。

## 结果

| 检查 | 结果 |
|---|---|
| 命令被 Pi 接受 | 是 |
| 候选列表 | `Select accepted-only command` |
| 产品确认框 | `Reconcile accepted-only command`、`Decision: abandon` |
| 用户确认 | Enter |
| reconciliation 落盘 | `product-accepted / abandon / pi-user / pty-product` |
| 原 command 记录 | 仍为 `accepted` |
| 退出 | 0 |

证据：`2026-11-28-product-reconcile.json`、`2026-11-28-product-reconcile-list.json`。

## 边界

- 当前产品入口只实现 `/subagents reconcile`；list/status 等未实现。
- 默认在 `<agentDir>/subagents` 下查找 `commands.jsonl`；找不到时需 `--journal`。
- 需交互 TUI；非 UI 模式拒绝。
- 不自动 reconciliation，不伪造 delivered。
