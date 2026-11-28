# 产品侧 `/subagents doctor` PTY 验证

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/product_doctor_probe.py 120 40`
- 扩展：仓库根 `index.ts`，真实 Pi 1.6.1，`--no-extensions -e index.ts`
- 前置：隔离 agentDir，写入 `subagents/run/launch/launch.json` 的 intent-only 记录

## 操作

```text
/subagents doctor --launch <tmp>/agent/subagents/run/launch
```

报告选择器默认选中 Close，发送 Enter 关闭。

## 结果

| 检查 | 结果 |
|---|---|
| 命令被 Pi 接受 | 是 |
| 报告状态 | `status=pending` |
| 重启动声明 | `safeToRelaunch=false` |
| finding | `launch intent exists without a claim; process start is unproven` |
| 写入 | 无；doctor 只读 |
| 退出 | 0 |

证据：`2026-11-28-product-doctor.json`。

## 边界

- 当前只实现只读 doctor；cleanup 仍需独立确认入口。
- 无 `--launch` 时扫描 `<agentDir>/subagents` 下的 `launch/launch.json`。
- 不启动、不杀死、不清理任何进程。
