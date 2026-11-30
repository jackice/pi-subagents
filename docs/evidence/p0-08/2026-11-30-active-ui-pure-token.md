# Active UI redraw 与纯 UI token 尝试

- 日期：2026-11-30
- 状态：**blocked，不是通过证据**

## Active streaming redraw

真实 TUI 发送 200 词故事 prompt，8s 内统计 `ESC[?2026h`：

- `activeFrames8s: 0`
- 模型实际在 Working；新增 spinner 计数 `130/8s = 16.25Hz`。
- 该 spinner 是 Pi core 的 Working 指示，不是本扩展的 HUD/dashboard 定时器；不能把整个 TUI 频率归因给 subagents。
- 本扩展定时器仍为 dashboard/inspector 1Hz、HUD 事件驱动。

因此没有获得 active merge refresh 的外部计数；`uiRedraw active` 保持 blocked。

## 纯 UI token

无 prompt TUI，期望 0/0：

- 即使显式 `--session-dir`，纯 UI 仍不生成 session JSONL（`sessionFiles: 0`），因此 `assistantMessages: 0` 是空集结果，不是有效 0/0 证据。
- token pure-UI 保持 asserted/blocked。

证据：

- `active-redraw-stream-2026-11-30.json`
- `pure-ui-token-2026-11-30.json`
