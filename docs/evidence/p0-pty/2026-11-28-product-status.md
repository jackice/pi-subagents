# 产品侧 `/subagents status` PTY 验证

- 日期：2026-11-28
- 入口：`uv run probes/p0-pty/product_doctor_probe.py 120 40 status`
- 扩展：仓库根 `index.ts`，真实 Pi 1.6.1，`--no-extensions -e index.ts`
- 前置：隔离 agentDir，写入 intent-only `launch.json`

## 结果

| 检查 | 结果 |
|---|---|
| 命令被 Pi 接受 | 是 |
| 运行列表 | `Subagent runs (1)` |
| 行内容 | `product-run status=pending events=0` |
| 写入 | 无；只读 |
| 退出 | 0 |

证据：`2026-11-28-product-status.json`。

## 边界

- 只列 launch 目录；不列内存中或未落盘的 run。
- corrupt launch 显示 `status=corrupt`，不阻断其他行。
- 无 `--launch` 细查；需要时用 `/subagents doctor --launch`。
