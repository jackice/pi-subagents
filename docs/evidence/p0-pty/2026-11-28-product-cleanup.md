# 产品侧 `/subagents cleanup` PTY 验证

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/product_cleanup_probe.py 120 40`
- 扩展：仓库根 `index.ts`，真实 Pi 1.6.1，`--no-extensions -e index.ts`
- 前置：隔离 agentDir，写入 intent-only `launch.json` 和 stale `lease/controller.json`

## 操作

```text
/subagents cleanup --launch <tmp>/agent/subagents/run/launch --reason pty-product
```

确认框默认选中 Yes，发送 Enter 确认。

## 结果

| 检查 | 结果 |
|---|---|
| 命令被 Pi 接受 | 是 |
| 确认框 | `Confirm launch cleanup` |
| cleanup 落盘 | `pi-user / pty-product / launchState=intent` |
| stale lease | 已释放，`controller.json` 不存在 |
| 进程操作 | 无 kill；只记录 cleanup |
| 退出 | 0 |

证据：`2026-11-28-product-cleanup.json`。

## 边界

- 只允许 `pending` / `interrupted` / `unknown`；`claimed` / `ready` / `terminal` / `cleaned` 拒绝。
- 用户必须确认进程已死、工作区副作用已理解；不验证用户陈述。
- 不删除 launch/identity/result/events 证据，不杀进程。
