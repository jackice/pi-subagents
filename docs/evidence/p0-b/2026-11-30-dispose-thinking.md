# P0-02 独立证据：dispose 清理与 thinking 可见性

- 日期：2026-11-30
- 范围：仅 P0-02 的 `dispose()` 与 thinking requested/resolved/effective 切片；不涉及 P0-08，不修改 `performance-budget.json`。
- 结论：**证据已记录，P0-02 仍为 running/partial，不得标记 passed。** P0-03/P0-08 未触碰。
- 探针：`probes/p0-b/dispose-and-thinking.mjs`（新增）
- 原始输出：`dispose-and-thinking-2026-11-30.txt`、`dispose-and-thinking-2026-11-30.json`
- 环境：pinned Pi **1.6.1**（`.baseline/pi161/node_modules/.bin/pi --version` = `1.6.1`）；`@earendil-works/pi-coding-agent` 1.6.1、`@earendil-works/pi-ai` 1.6.1；Node v25.9.0；Darwin arm64；git `6e87a74`（探针未跟踪）。
- 运行：`cd probes/p0-b && node dispose-and-thinking.mjs`（`probes/p0-b/node_modules` 临时指向 `../../.baseline/pi161/node_modules`；此链接被 gitignore）。exit 0，`errors: []`。

## 1. dispose 清理

探针使用 `process.getActiveResourcesInfo()`、`process._getActiveHandles()` 做前后差分；listener 清理通过 `session._eventListeners` / `session._unsubscribeAgent` 这类**非公开内部字段**观察，属于运行时内省证据，不是公开契约。

### D1 空闲会话 dispose

| 观察 | 结果 |
|---|---|
| dispose 前订阅 listener 数 | 3 |
| dispose 后 listener 数 | 0 |
| dispose 后 `_unsubscribeAgent` | `undefined`（已断开 agent） |
| `dispose()` 抛错 | 无 |
| dispose 后再 `abort()` | 无抛错 |
| dispose 后旧 listener 在新一轮 prompt 中的调用次数 | `[0,0,0]` |
| 活跃资源差分（dispose 前 → 后） | `{FSReqPromise: -1}`，句柄差分 `{}` |

补充语义：dispose 后再调用 `session.prompt()` **仍能完成**（`promptAfterDisposeError: null`）。由于 agent 订阅已断开，该轮不会经过 `_handleAgentEvent` 的会话持久化路径。也就是说 `dispose()` 是“清理+失联”，不是对象级禁用；上层不得在 dispose 后继续复用 session 做需要持久化的工作。

### D2 工具执行中 dispose

从自定义工具的 `execute()` 内部（工具已启动后 100ms）调用 `dispose()`，工具故意忽略 abort signal：

| 观察 | 结果 |
|---|---|
| `toolStarted` / `toolCompleted` | `true` / `true` |
| dispose 后工具写 canary | 存在（`TOOL_COMPLETED_AFTER_DISPOSE`） |
| dispose 后 listener 新增事件数 | 0（12 → 12） |
| dispose 后 listener 数 | 0 |
| dispose 前后资源/句柄差分（等待 1.4s 后） | `{}` / `{}` |
| `dispose()` 抛错 | 无 |

**关键限制**：`dispose()` 会 abort agent，但**不会强制终止忽略 signal 的自定义工具**。工具在 dispose 之后仍完成并产生副作用。这是 P0/P6 必须显式约束的边界：子代理工具实现必须监听 abort signal 并自行清理；dispose 不能作为副作用隔离保证。此前 `abort-and-dispose.mjs` 的事件序列同样表明 `tool_execution_start` 不等于实际执行，需以 canary/工具结果为准。

### D3 创建/销毁循环

5 次 create → subscribe → dispose 循环：第一轮与最后一轮活跃资源均为 `{FSReqPromise: 1}`，句柄均为 `{}`；首末差分与前后差分都为 `{}`，未观察到 listener/timer/socket 累积。

### D4 缓存预热定时器（受限）

设置 `cacheWarming: 'idle'` 后完成一轮请求再 dispose：

- `cacheWarmingStatus` 在 dispose 前为 `{state:"inactive", reason:"cache lifetime unavailable"}`。
- 因此 faux provider 下没有实际创建预热定时器；资源差分 `{}` 只能说明“无定时器可泄漏”，**不能证明缓存预热 timer 被 cancel 的路径**。

已读实现：`AgentSession.dispose()` 显式调用 `_cacheWarmer.cancel()` 并置空 `onWarmed`，且调用 `cleanupSessionResources(sessionId)`（`@earendil-works/pi-ai` 的 session-resource 注册表）。但本切片未能在运行时触发该 timer，故该项记为 **blocked/未验证**，原因可复现：faux provider 不提供 cache lifetime。

### dispose 小结

- 已验证：listener 数组清空、agent 订阅解除、5 次循环无资源增长、空闲 dispose 后资源回到基线、dispose 不抛错。
- 部分验证：timer 清理只在无 timer 可触发的条件下为“空差分”，不是主动 cancel 证据。
- 未验证/限制：忽略 abort 的工具会越过 dispose 继续执行；真实 provider 的 socket/流式连接的 dispose 清理未被覆盖（faux 无网络 socket）。

## 2. thinking requested / resolved / effective

`thinking_*` 流事件位于 `message_update.assistantMessageEvent`，**不是** AgentSession 顶层事件；顶层只有 `thinking_level_changed`。探针同时记录顶层事件与嵌套流事件。

| 场景 | requested | resolved (`session.thinkingLevel`) | `supportsThinking` | available | effective（provider `options.reasoning`） | 可见 thinking |
|---|---|---|---|---|---|---|
| 非 reasoning 模型 | `high` | `off` | `false` | `["off"]` | `null` | 无 |
| reasoning 模型 | `high` | `high` | `true` | `off,minimal,low,medium,high` | `"high"` | `thinking_start/delta×2/end`，assistant content `["thinking","text"]`，文本 `P0B_THINKING_VISIBLE` |
| reasoning 模型，先 `off` 再 `setThinkingLevel("max")` | `off` → `max` | `off` → `high` | `true` | 同上 | 请求 1 `null`，请求 2 `"high"` | 请求 2 仍只有 text 流（faux 未按 reasoning 级别生成 thinking） |

要点：

1. **requested ≠ resolved**：非 reasoning 模型请求 `high` 被会话层夹到 `off`；`max` 在 1.6.1 的 faux reasoning 模型上被夹到 `high`，并发出 1 次 `thinking_level_changed`（level=`high`）。
2. **effective 在 provider 边界可观测**：faux `stream` 收到的 `options.reasoning` 分别为 `null`（off/不支持）与 `"high"`，可作为“实际发往 provider 的推理档位”证据。
3. **thinking 内容可见性**：只有 provider 返回 thinking 块时，assistant message 才包含 `type:"thinking"` 与对应流事件；faux 不会依据 `options.reasoning` 自动生成 thinking，因此 `setThinkingLevel("max")` 的第二次请求 text-only 是 **faux 行为限制**，不能推断真实 provider 的等价性。
4. `session.supportsThinking()` 与 `getAvailableThinkingLevels()` 与模型 `reasoning` 标志一致。

## 3. 未覆盖 / blocked

- 真实 provider 的 thinking 映射（Anthropic `thinking` budget、OpenAI reasoning effort 等）未验证；faux 只暴露 provider-neutral `options.reasoning`。
- faux 不模拟 provider 侧 clamp；`max → high` 是会话层结果，不是 provider 结果。
- 网络 socket / 真实流式连接在 dispose 时的清理未验证（faux 无 socket）。
- 缓存预热 timer 的 cancel 路径未在运行时触发（`cache lifetime unavailable`，见 D4）。
- `process._getActiveHandles()` 与 `_eventListeners` 是非公开 API，仅作证据；产品代码不得依赖。
- 未验证子代理 runner/detached 进程在 dispose 时的清理；本切片只覆盖 `AgentSession`。

## 4. 状态

- P0-02：仍 **running/partial**，本文件只补充 dispose/thinking 两个独立证据点。
- P0-08：保持 blocked，未修改任何 P0-08 文件；`performance-budget.json`、`index.ts`、`src/` 未改动。
