# 真实 Pi TUI render 端点

- 日期：2026-11-30
- 方式：真实 PTY + Pi 1.6.1 TUI；扩展在 `ctx.ui.custom` 的 `render(width)` 内计时紧凑 card 与 100 行 inspector 文本，50ms 触发重绘。
- 样本：522 次 render
- 宽度：108 列

| 项 | P95 | max |
|---|---:|---:|
| compact card lines | 0.0274ms | 0.0777ms |
| inspector 100 行 wrap | 0.2019ms | 0.2960ms |

均低于目标 2ms / 15ms。边界：测的是 card/inspector 组件的 render body 在真实 Pi TUI overlay 中执行，不含 Pi 外层 tool-card shell 或终端绘制成本。

证据：`render-tui-2026-11-30.json`、`probes/p0-pty/render-timing-extension.ts`、`probes/p0-pty/render_timing_probe.py`。
