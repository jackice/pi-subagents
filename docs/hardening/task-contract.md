# Task 契约冻结（H0-07）

- 契约来源：计划 v1.4 §2.2 / §7.5 / §7.7
- 本文件只冻结"字段、入口、可达性、旧调用映射、待确认项"，不表示后续修复已完成。
- 实测环境：Pi 1.6.1 与 1.7.0，真实 SDK 会话 + faux provider，临时 agentDir/cwd，无网络、无付费模型。
- 证据：`evidence/h0/{min,prod}-task-contract-probe.json`、`{min,prod}-host-contract-probe.json`、`{min,prod}-abort-probe.json`。

## 1. 唯一模型工具

| 项 | 冻结值 | 实测 |
|---|---|---|
| 名称 / label | `task` / `Task` | 宿主要求 `name` 全局唯一；本机无其它扩展注册 `task` |
| `executionMode` | `sequential` | 可设置并在定义上生效 |
| schema 形态 | 单个 TypeBox `Type.Object`，`additionalProperties:false`，`action` 为 8 个字面量 union | flat schema 被宿主接受；嵌套 `tasks`（minItems 1 / maxItems 4 / additionalProperties:false）通过 |
| promptSnippet | `task: delegate work to a configured agent` | 计划未要求改系统提示词；仅作 Available tools 一行 |
| renderShell | `self` | 见 §4 |

`action`：`list | run | status | wait | cancel | steer | resume | follow_up`（旧 `parallel` 合并进 `run`）。

## 2. 必填/可选字段（与计划一致，冻结）

| action | 必填 | 可选 |
|---|---|---|
| list | action | — |
| run | action, goal, mode, tasks | deliveryId（仅受信已绑定 SDD） |
| status | action | delegationId，或 runId+attemptId（互斥） |
| wait | action, runId, attemptId | — |
| cancel | action, runId, attemptId | — |
| steer | action, runId, attemptId, message | — |
| resume | action, runId, attemptId, task | mode |
| follow_up | action, runId, attemptId, task | mode |

`tasks[]` 项：`{ agent, task, name?, nodeId? }`。长度上限（goal 1024 B、task/message 64 KiB、name 80 B、请求 256 KiB、批次文本 256 KiB）由 `validateTaskParams` 实施，schema 本身只做形态与枚举。

## 3. 宿主可达性（实测结论）

1. **schema 校验先于 execute**：`action:"parallel"` 被宿主拒绝（`expected one of [...]`），`execute` 未运行 → 模型无法绕过 action 白名单。
2. **`onUpdate` 真实到达**：两次 `onUpdate` 产生两次 `tool_execution_update`，可用于前台卡片实时刷新。
3. **Esc/abort 联动**：`session.abort()` 触发工具 `signal.aborted`，等待型工具返回 `wait_cancelled` 且 `prompt()` 不 reject → 前台 run/resume/follow_up 的"取消本次 invocation 绑定的未终结 Attempt"接缝成立。
4. **幂等身份可行**：tool execute 时当前 `toolCallId` 对应的 assistant entry **已持久化在 branch**，`getBranch()` 中唯一匹配（含 name），且 entry 的 `parentId` 可用于 `originBranchId`；不能用 `getLeafId()`（execute 时 leaf==当前 entry，随后会移动）。
5. **受守卫阻断的调用仍产生 `tool_execution_start`**：`toolCalls` 指标必须区分 blocked/denied，否则会把被拒调用计成真实工具执行。
6. **`getContextUsage()`** 在空会话返回 `{tokens:0, contextWindow:128000, percent:0}`；unknown 判定不能仅用 falsy。

## 4. 单卡片渲染契约（H4-05 修正后）

实测（`host-renderer-probe`）：

| 事实 | 影响 |
|---|---|
| `renderShell:"self"` 时宿主把 **outer width** 交给渲染器，且**不加 padding**（`selfRenderContainer` 是 `Container`，不是 `Box`） | 扩展必须自己 wrap 到 `width` 并应用 `context.outputPad`；`renderShell:"default"` 才有宿主 padding（对照左 pad=2） |
| `renderCall` 与 `renderResult` 的返回组件被依次加入同一 `selfRenderContainer`，`updateDisplay` 先清理再重加 | 单卡片可行，但 **call 组件必须在 `render()` 时读取共享 state**；预先算好行会在有 result 后重复渲染 call（本探针第一版即复现该 bug） |
| `renderResult` 每次 update 只调用一次；`lastComponent` 对 result slot 常为 `undefined` | 卡片复用依赖"同一组件实例 + `setProps`"，不能依赖 `lastComponent` |
| self 模式自带一个前导空行（`Spacer(1)`） | 扩展不得再追加前导空行 |
| 宿主对 self 输出不做裁剪 | 超宽行会直接溢出：必须 `displayWidth` 预算后 wrap |

## 5. 旧 → 新调用映射（用户现状）

用户 SDD Skill（`~/.pi/agent/skills/subagent-driven-development`）当前基线是 **Pi 1.6.0 / pi-subagents 0.90.0**：

| 旧调用 | 新路线 | 备注 |
|---|---|---|
| `subagent({action:"validate", workflow})` | H0 静态校验 + `task` validation；不新增 `validate` action | 迁移前必须先把 workflow 脚本需求转成 Skill 内的顺序 task 调用 |
| `subagent({workflow, async:true, args})` | `task.run`（`mode:"background"` 得 admitted receipt）+ `task.wait` | 不实现 workflow script 解释器 |
| `runs.run` / `runs.all`（`workflows/task.js`） | `task.run` 单成员 / 多成员（1..4） | 顺序与并发由 Skill 编排，Runtime 不建 DAG |
| `reuseFrom`（恢复） | `/subagents sdd reuse <deliveryId> <nodeId>` 或受信 Facade（精确 AttemptRef） | 模型 action 不暴露 reuseFrom |
| `status` 的 stopCause / 子运行 | `task.status` / `task.wait`（精确 ref）+ `Review: unverified` 语义 | 执行态与 verdict 两轴 |
| 旧 `parallel` action | `task.run` 多成员（同批统一 mode） | 只读批次默认容量 2 排队 |

结论：用户 SDD 必须在 H3-02a/H3-03 迁移后才能替换生产工具；未迁移前不得切换默认工具（T74 门禁）。

## 6. 工具名冲突与注册

- 本机已装扩展中未发现注册 `task` 的工具（静态扫描 `~/.pi/agent/npm/node_modules/@jackice`）。
- Pi 对同名工具注册在**加载期** fail closed（`Tool "task" conflicts with ...`），因此不会出现静默 shadow；若未来出现冲突，按计划"隔离测试 + 用户显式停用"处理，不靠注册顺序抢占。
- pi-tool-ui 对 `task` / 历史 `subagent` 原样 passthrough（`resolver.js` 只处理 edit/hashline/bash/write/read）。

## 7. SDD 入口与独立工作树授权（用户确认项）

计划 §H3-02a B 的路线：`/subagents sdd init <deliveryId> [--worktree <abs>]`、`bind <deliveryId> <nodeId> <agentId>`、`status`、`reuse`。

- H0 已确认：现有 `/subagents` 只有 `status` 等管理命令，**没有** `sdd init/bind/reuse`，也无 chain/SDD execute 的 Facade 方法 → 这三条是本轮新增窄命令，不是既有功能。
- H0 未确认（需用户明确回答）：日常是否接受"模型开始关键 Agent 调用前，由用户执行一次 `init`+`bind`"的人工确认；若不可接受，是否已有可复用的受信 extension caller。
- 工作树：`WorktreeManager.acquire` 只创建 detached HEAD，不支持 adopt 既有目录；用户已存在的独立 worktree 需按计划用 durable workspace reservation 绑定，不由 Runtime 删除。

## 8. 待办（H1 起）

1. `validateTaskParams` 单源（TypeBox + TS `Static`），覆盖跨字段条件与字节上限。
2. `normalize/delegate` 入口 + durable admission（含 `delegationId/goal/mode/members`、请求摘要、resolved 摘要）。
3. `AttemptRef` / `DelegationRef` / `WaitOutcome` / `ControlReceipt` DTO 落地并写入模型 content 的有界序列化。
4. 单卡片 renderer（call 组件按 state 懒渲染、扩展自应用 outputPad、pi-ui ToolCard 组合）。
5. `toolCalls` 指标按 toolCallId 去重并区分 blocked。
