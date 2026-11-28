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

### 1.5 真实子会话事件接入

新增 `subagent-extension.ts` + `subagent_pty_probe.py`：

- F4 触发一个真实 `createAgentSession` 子会话（faux provider + 真实 `slow_probe` 工具 + 原生 read）。
- 父 TUI 的 widget 直接消费子会话真实事件：
  - `P0_SUBAGENT_RUNNING`
  - `tool_execution_start` → `tool-start-slow_probe` canary
  - `tool_execution_end` → `tool-end-slow_probe` canary
  - `agent_settled`/最终文本 → `P0_SUBAGENT_DONE` + done canary
- 真实子会话在 Inspector 关闭后继续完成，没有被 UI 关闭误杀；随后 `/quit` 正常 shutdown。

### 1.6 运行中 Inspector

- 在 `tool_execution_start` 后、子会话仍在运行时按 F3：
  - overlay 出现 `P0_SUBAGENT_INSPECTOR`；
  - 文本包含 `state=running` 与 `tool slow_probe: start`；
  - Esc 关闭并写 canary；
  - 子会话随后继续完成（done/tool-end canary），再 `/quit`。
- 完成后再次 F3：Inspector 文本包含 `state=done` 与完整 transcript（120 列）。
- 40 列下 Inspector 仍显示工具行，但 `state=done` 被宽度截断；需在正式 Inspector 做宽度分段/滚动，而不是依赖单行完整文本。



### 1.7 stop / steer / 前台 Esc

使用 `control_pty_probe.py` 的四个场景（均 120×40）：

| 模式 | 结果 |
|---|---|
| `steer` | 工具执行中 F6；`steer-queued`/`steer-delivered` canary；done 文本 `P0_STEER_ACK`；exit 0 |
| `stop` | 工具执行中 F5；`P0_SUBAGENT_CANCELLING` → `CANCELLED`；`tool-aborted`/`stop-request-shortcut`/`cancelled-shortcut`；无 done；exit 0 |
| `escape` | 工具执行中前台 Esc；`stop-request-escape`/`cancelled-escape`；`tool-aborted`；无 done；exit 0 |
| `inspector-esc` | F3 打开 Inspector 后 Esc；只触发 `inspector-esc`，运行继续到 done；无 stop/cancel canary；exit 0 |

关键语义：

- 前台 Esc 只在 run running 且 Inspector 未打开时被扩展消费；Inspector 打开时 Esc 优先关闭 overlay。
- Stop/Esc 会调用 `session.abort()`；本探针的 slow tool 监听 abort signal，因此 `tool-aborted` 后没有继续写入副作用。
- 停止后 HUD 显示 `CANCELLED`；不会写 `done`。
- Steer 在工具执行期间注入，子会话收到 `P0_STEER_MESSAGE` 并产生新 assistant 文本。



### 1.8 正式 control facade 接入

新增 `src/runtime/control.ts`，PTY 扩展不再直接调用 `session.abort()/steer()`，而是通过 facade：

- `spawn` 创建 `RunHandle`/`RunSnapshot`，状态 `running`；
- `cancel(handle, commandId)`：同 commandId 幂等，不同 payload/kind 冲突拒绝；accepted → executor.abort → delivered/unknown；终态 `cancelled`/`interrupted`；终态后新命令 rejected；
- `steer(handle, commandId, message)`：accepted → queued/delivered；`noteSteerDelivered` 把 queued 提升为 delivered；终态/空消息/容量/过期 attempt 拒绝；
- `complete(handle, state)`：成功/失败走同一终态提交，禁止 cancelling 时提交 succeeded；
- `waitForTerminal`、`subscribe`、`inspect`。

单元测试：`tests/unit/control.test.ts` 10/10、`tests/unit/journal.test.ts` 4/4、`tests/integration/durable-uds.test.ts` PASS。

PTY 扩展现在：

- 在 `P0_JOURNAL_ROOT` 下写 durable journal；
- 通过 `ControllerLeaseStore` 获取 controller lease，TTL 60s，20s 续期；
- spawn 独立 `src/runner/runner-main.ts` 进程承载真实 child session；
- 通过 `UdsClient.onEvent` 订阅 runner 的 `tool_start/tool_end/assistant/steer_delivered/state` 事件，更新 HUD/Inspector；
- 通过 `RemoteControlExecutor` 把 stop/steer 发到 runner。

PTY 证据（120×40）：

| 模式 | runner 证据 |
|---|---|
| steer | `steer-receipt-queued`；`steer-delivered`；`runtime-terminal`；done `P0_RUNNER_FINAL`；journal_runs=1 |
| stop | `cancel-receipt-accepted/delivered`；`tool-aborted`；`runtime-terminal`；无 done；journal_runs=1 |
| escape | 同上；`stop-request-escape`/`cancelled-escape`；journal_runs=1 |
| inspector-esc | 无 cancel receipt；`runtime-terminal`；运行继续到 done；journal_runs=1 |

Inspector 运行中/完成后均在 UDS runner 模式下通过。

跨进程 UDS runner 已在 `tests/integration/durable-uds.test.ts` 与 `tests/integration/real-runner-lease.test.ts` 通过：真实 child session、lease/epoch、steer/cancel、journal restore。

限制：lease renewal/takeover 已有 runner integration 覆盖；PTY 现已提供 doctor/cleanup/takeover 入口；无 OS peer 认证；Inspector 事件只来自语义事件，不是完整 transcript；resume/follow-up 未完成。

### 1.9 PTY doctor / cleanup / takeover

- `F7`：打开 `doctorLaunch` 只读报告（`P0_DOCTOR <status>`），Esc 关闭；doctor 失败/状态 canary 写入。
- `F8`：仅当 doctor 状态为 `pending/interrupted/unknown` 时进入用户确认 overlay；按 `y` 才写 `cleanup.json`，并停止 stream/client/runtime、释放 lease、清理 runner。
- `F9`：用户确认后 epoch+1 takeover；旧 stream/client 关闭，新 lease + UdsClient/EventStream 建立，`runtime.rebindExecutor` 路由后续控制；旧 controller 得到 `STALE_EPOCH`。
- 实测：
  - `takeover`：`takeover-confirmed`、`cancel-receipt-delivered`、`runtime-terminal`，exit 0。
  - `cleanup`：runner 被杀死后 F7 得 `doctor-interrupted`，Esc 关闭，F8 确认后 `cleanup-confirmed`，exit 0。
- 证据：`governance-takeover-120x40-2026-11-28.txt`、`governance-cleanup-120x40-2026-11-28.txt`。
- `F10` 模拟 transport drop：drop 后立即 F5；RemoteControlExecutor 重试 5 次并重连 UDS，`cancel-receipt-delivered`/`runtime-terminal` 通过；事件流 watermark 重连由 integration test 覆盖。



## 2. 未验证 / 限制

- PTY 强制断线与断线期间控制重试已通过；重试上限 5 次，最终失败仍报 unknown。
- 无内核 peer credential；cleanup 由用户确认，不自动清理。
- 未验证 resume/follow-up。
- 子会话事件通过 runner 语义事件展示；尚未验证 Pi 原生 `subagent` 工具卡片的 `tool_execution_update` 与完整 transcript 一致性。
- 未验证 switch/fork/tree/reload 后的 epoch/HUD 清理。
- 未验证 TODO、Prompt、Tool UI、Hashline 组合；未验证焦点冲突与 Ctrl+O。
- 未验证窄宽 0/1/2 列的 host 行为与安全降级。
- 未验证 ANSI/OSC52/bidi/Unicode 宽度；本探针只搜索纯文本。
- 未验证真实模型流式期间的重绘频率与合并预算。
- 探针的 stop/steer 是 shortcut 直接调用，不是模型 `subagent` 工具 action；正式 action 路由仍需 P1/P4 验证。

## 3. 后续

1. 把 stop/steer/Esc 接到正式 runtime 控制 API 与 durable receipt，而不是探针全局变量。
2. 增加后台跨进程 stop/steer、resume/follow-up。
3. 在 10 列以下明确 host 最小宽度或降级策略；不能宣称已支持 0/1/2。
4. 与 TODO/Prompt/Tool UI 实际安装组合做回归。
