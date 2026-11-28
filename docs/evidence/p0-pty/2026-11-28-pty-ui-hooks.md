# P0-06 真实 PTY 与 UI 钩子最小探针

- 日期：2026-11-28
- 环境：Pi 1.6.1（Bun global）、Node v25.9.0、Darwin arm64
- 探针：`probes/p0-pty/probe-extension.ts`、`probes/p0-pty/pty_probe.py`
- 证据：`pty-<width>x<height>-2026-11-28.txt`
- 结论：**P0-06 仅完成最小切片，status = running；不得标记 passed。**

## 1. 已验证

### 1.1 隔离 PTY 启动

- 通过 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR` 指向临时目录。
- 启动参数：`--no-extensions -e probe-extension.ts --no-skills --no-prompt-templates --no-themes --no-context-files --no-mcp --no-session --tui-mode regular`。
- 扩展在真实 TUI 中加载；PTY 退出码 0（`/quit` 后）。
- `session_shutdown` 写入 canary，证明正常退出清理路径被调用。

### 1.2 状态、widget 与实时更新

在宽度 20/30/40/120/240 下均观察到：

- `ctx.ui.setStatus('p0-pty', 'P0_PTY_STATUS')` 可见；
- `ctx.ui.setWidget('p0-pty', [...])` 的 `P0_PTY_HUD_LINE_1/2` 可见；
- 600ms 后 `setWidget` 更新为 `P0_PTY_HUD_UPDATED` 可见；
- 证明真实 TUI 下 widget 渲染与后续重绘可用。

### 1.3 快捷键与 overlay

- `pi.registerShortcut('f2', ...)` 在真实 PTY 下可用；发送 `\x1bOQ` 后写入 shortcut canary。
- Shortcut 内 `ctx.ui.custom(..., { overlay: true })` 显示 `P0_PTY_OVERLAY_OPEN`。
- 发送 Esc 后 `handleInput` 收到 `\x1b`，overlay 关闭，写入 escape canary。
- 证明公开快捷键、overlay、Esc 输入路径可用。

### 1.4 极窄宽度

| 宽度 | 结果 |
|---|---|
| 20 | HUD/status/overlay/退出全部通过 |
| 30 | 通过 |
| 40/120/240 | 通过 |
| 10 | 30 秒内未出现 HUD/status，最终被 SIGKILL；无 canary |
| 2 | 同上 |

结论：当前 Pi TUI 在 10 列及以下未进入可用 editor/HUD 状态；本项目不能假设 0/1/2 列可安全降级。P0-06 的极窄要求仍需 host-level 验证或明确 host 最小宽度。

## 2. 未验证 / 限制

- 未接入真实 subagent 工具事件；widget 更新来自 setTimeout，不是 `tool_execution_update`。
- 未验证 Inspector、后台 stop/steer、前台 Esc 取消、resume/follow-up。
- 未验证 switch/fork/tree/reload 后的 epoch/HUD 清理。
- 未验证 TODO、Prompt、Tool UI、Hashline 组合；未验证焦点冲突与 Ctrl+O。
- 未验证窄宽 0/1/2 列的 host 行为与安全降级。
- 未验证 ANSI/OSC52/bidi/Unicode 宽度；本探针只搜索纯文本。
- 未验证真实模型流式期间的重绘频率与合并预算。

## 3. 后续

1. 把探针接到真实 `subagent` 工具的执行/更新事件，而不是 setTimeout。
2. 增加 Inspector/stop/steer 与前台 Esc 的真实 PTY 用例。
3. 在 10 列以下明确 host 最小宽度或降级策略；不能宣称已支持 0/1/2。
4. 与 TODO/Prompt/Tool UI 实际安装组合做回归。
