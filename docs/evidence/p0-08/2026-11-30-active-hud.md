# Active HUD redraw

- 日期：2026-11-30
- 真实 TUI 加载带计数补丁的候选 bundle，活跃 background run 存在。
- 10s 内候选扩展的 `setWidget('subagents', ...)` 调用：**1 次**（0.1Hz）。
- 该值只统计候选 HUD 更新，不含 Pi core spinner；idle 场景仍 0.6Hz，dashboard 0.2Hz。
- 满足“扩展活跃刷新 ≤10Hz”，且 HUD 是事件驱动，不是持续轮询。

边界：计数补丁写在临时 bundle，已从生产包删除；生产包未引入调试代码。

证据：`active-hud-2026-11-30.json`。
