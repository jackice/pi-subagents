# 产品侧 `/subagents inspect` PTY 验证

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/product_doctor_probe.py 120 40 inspect`
- 扩展：仓库根 `index.ts`，真实 Pi 1.6.1，`--no-extensions -e index.ts`
- 前置：隔离 agentDir，写入 intent、events 和 result（result 文本含 canary `SECRET`）

## 操作

```text
/subagents inspect --launch <tmp>/agent/subagents/run/launch --events 2
```

报告选择器默认选中 Close，发送 Enter 关闭。

## 结果

| 检查 | 结果 |
|---|---|
| 命令被 Pi 接受 | 是 |
| doctor 行 | `doctor: status=pending safeToRelaunch=false events=2` |
| result 行 | `result: present state=succeeded textChars=6` |
| 事件行 | `#1 state=running`、`#2 tool_start tool=slow_probe` |
| 泄漏 canary | 文本 `SECRET` 未显示 |
| 写入 | 无；只读 |
| 退出 | 0 |

证据：`2026-11-28-product-inspect.json`。

## 边界

- 不读取或展示 result 文本正文，只显示状态和长度。
- 不展示工具参数/输出；事件仅显示 type、state、toolName、isError。
- 不提供 live 控制、取消或 steer。
- 仅读取已落盘证据；无事件时显示空列表。
