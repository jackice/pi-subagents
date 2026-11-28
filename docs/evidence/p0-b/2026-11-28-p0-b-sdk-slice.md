# P0-B SDK 最小垂直切片

- 日期：2026-11-28
- 环境：Pi **1.6.1**（`/Users/jackice/.bun/bin/pi`）、Node v25.9.0、Darwin arm64
- 证据：`sdk-baseline-2026-11-28.txt`、`control-and-isolation-2026-11-28.txt`
- 探针：`probes/p0-b/sdk-baseline.mjs`、`probes/p0-b/control-and-isolation.mjs`
- 结论：**P0-02 仅完成最小切片，status = running/partial；不得标记 passed。** P0-03 未开始。

## 1. 已验证

### 1.1 真实 `createAgentSession`

- 使用安装版 `@earendil-works/pi-coding-agent@1.6.1` 的真实 `createAgentSession`、`DefaultResourceLoader`、`SettingsManager.inMemory`、`SessionManager.create`、`ModelRuntime`。
- `DefaultResourceLoader` 设置 `noExtensions/noSkills/noPromptTemplates/noThemes/noContextFiles` 后：extensions=0、skills=0、prompts=0、themes=0、agentsFiles=0；system prompt 为探针指定文本。
- `createAgentSession({ tools: ['read','grep','find','ls'] })` 后 `getActiveToolNames()` 与 `getCallableToolNames()` 均为这 4 个；`getAllTools()` source 全部为 `builtin`。
- 真实原生 `read` 工具执行一次，结果包含 fixture 内容；最终 assistant 文本为权威结果；usage 由 faux provider 生成。

### 1.2 ambient 扩展隔离

- 在隔离 `agentDir/settings.json` 中写入 `extensions: [evil-extension.mjs]` 与 `defaultTools: ['bash']`。
- 带 `noExtensions:true` + 显式 `tools`：扩展未执行（canary 不存在），`extensionCount=0`，`bash` 不在 callable 中。
- 去掉 `noExtensions` 的对照：同一配置的扩展被执行（canary 存在），`extensionCount=1`。
- 结论：`noExtensions` 是必要的隔离开关；`settings.defaultTools` 不会扩大显式 `tools` 白名单。

### 1.3 公开 pre-dispatch 钩子

- 通过 `DefaultResourceLoader({ extensionFactories: [...] })` 加载内联受信扩展，`pi.on('tool_call', ...)` 观察到 `write` 调用。
- 返回 `{ block: true, reason: 'P0B_BLOCKED_BEFORE_EXECUTION' }` 后：
  - **写入 canary 不存在**（实际副作用为 0）；
  - 工具结果为 block reason；
  - 最终 assistant 文本正常返回。
- **重要事件语义**：即使调用被 block，`tool_execution_start` 事件仍出现 1 次。因此 `tool_execution_start` 不能作为“实际执行已发生”的证据；P0/P6 必须以真实副作用、工具结果与 `tool_execution_end` 语义综合判断。
- 该钩子能覆盖原生 `write` 的直接工具调用；是否覆盖所有受信扩展、间接工具、`ctx.executeTool()` 与动态注册，仍待 P0-02/P6 canary。

### 1.4 原生 reopen / follow-up

- 首次会话保存到真实 JSONL；`SessionManager.open(path, sessionsDir, cwd)` 后重新 `createAgentSession`。
- 重新打开后历史为 `system,user,assistant,toolResult,assistant`，旧 `read` 工具结果仍为 1 次，**没有重放旧工具调用**。
- 新 prompt 追加 `user,assistant`，最终文本为 `P0B_SECOND_TURN`。
- 该切片证明“干净边界 reopen + 新消息”可用；未证明 compaction 边界、未配对工具、权限变化与崩溃恢复。

### 1.5 原生 steer

- 自定义慢工具执行期间调用 `session.steer('P0B_STEER_MESSAGE')`。
- 时间线出现 `tool_execution_start → queue_update → tool_execution_end → … → turn_start → P0B_POST_STEER`。
- transcript 含 steer 用户消息，最终 assistant 为 `P0B_POST_STEER`。
- 说明：探针在事件回调中异步调用 steer，未在测试结束时捕获 receipt；`queue_update` 与最终 transcript 是投递证据，不宣称 receipt 已验证。

### 1.6 两个会话并发

- 两个独立 cwd、agentDir、SessionManager、ModelRuntime 与 faux provider 并发运行。
- 各自只读到自己的 fixture，最终文本分别为 `P0B_CONCURRENT_A_DONE` / `P0B_CONCURRENT_B_DONE`；无串话。

### 1.7 扩展/自定义工具白名单

- 内联受信扩展注册 `evil_tool`、`customTools` 注册 `custom_evil`，会话只允许 `tools:['read']`。
- `getActiveToolNames()` 与 `getCallableToolNames()` 均只有 `read`；`getAllTools()` 只有 `read`。
- faux 模型强行调用 `evil_tool`：工具结果 `Tool evil_tool not found`，canary 不存在，`custom_evil` 也未执行。
- `tool_execution_start` 事件仍出现 1 次（未知工具调用），但实际 side effect 为 0；再次证明事件不能当执行证据。
- 限制：只覆盖直接注册的扩展/自定义工具；未覆盖 `tool_search`、codemode、MCP、`ctx.executeTool()` 间接路径。

### 1.8 abort 与取消边界

- **执行中工具**：工具开始执行后 300ms 调用 `session.abort()`：
  - 工具收到 abort signal（`signalAborted=true`）；
  - 工具忽略 signal 并完成写入 canary（`toolCompleted=true`、`canaryExists=true`）；
  - `abort()` 等待约 903ms 至工具结束，`agent_settled.aborted=true`。
  - 结论：`abort()` 不会强制终止正在执行的工具；调用方必须报告可能的副作用，不能声称“取消即未执行”。
- **模型流中**：faux 慢流（1 token/s）开始后 150ms 调用 `abort()`：
  - `abort()` 等待约 5s 直到流结束；最终无 assistant 文本；`agent_settled.aborted=true`。
  - 结论：本探针下 abort 等待空闲而不是立即中断 provider 流；真实 provider 的 HTTP abort 行为需 P0-C/D 验证。
- 未验证 `dispose()` 后的 listener/timer/socket 清理；未验证取消与终态提交竞态。

### 1.9 手动 compaction

- 8 轮长会话后调用 `session.compact('Summarize the probe transcript.')`。
- 事件：`compaction_start(manual)` → `compaction_end(manual)`；无错误。
- 结果包含 `summary='P0B_COMPACTION_SUMMARY'`、`firstKeptEntryId`、`tokensBefore=35313`、`estimatedTokensAfter=22068`、usage 与 details。
- 会话消息从 `system,user,assistant...` 变为 `system,compactionSummary,user,assistant,...`，后续历史保留。
- 限制：faux summarizer、单次手动 compaction；未验证自动阈值/overflow、失败回退、真实 provider 的 usage 归因。

## 2. 未验证 / 限制

- faux provider 是确定性测试 provider，不是真实模型/认证；真实 provider 的 auth、retry、timeout、compaction、usage 归因仍待 P0-B/P2。
- 未验证 `bindExtensions` 在真实 Gate/第三方扩展下的 `resources_discover`、动态工具注册、`tool_search`/codemode/MCP 间接调用。
- 未验证 `dispose()` 后 shell 子进程/定时器/监听器清理；未验证 `abort()` 与取消竞态。
- 未执行 pack 安装、detached 进程、UDS/锁/identity、PTY；P0-03/P0-04/P0-06 仍 pending。
- pre-dispatch 只证明原生 `write` 直连；未证明所有副作用入口。
- 未验证 thinking 的 requested/resolved/effective 差异（faux `reasoning:false`）。
- `tool_execution_start` 在 block 时仍触发，需在设计与测试中明确，不可误判为副作用发生。

## 3. 对后续任务的影响

1. P0-02 需补：真实 provider auth、compaction、abort/cancel、间接工具 canary、`dispose` 清理、thinking 实测、跨进程身份。
2. P0-03 可在本切片上抽出共享 executor，但必须先冻结 transport 与进程生命周期。
3. P0-06/P6 的“工具已执行”证据不能只看 `tool_execution_start`。
4. 现有 `pi-subagents@0.90.0` 继续作为生产实现；本切片不改变生产。
