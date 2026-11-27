# Pi Subagents — 完整实施计划 v1.1

> 2026-11-27 · 修订基线 · 取代 v1.0 全文；依据 `pi-subagents-v1.0-architecture-audit.md` 的 B01–B08、M01–M09。允许直接执行 P0，后续依门禁解锁。本文不是运行验收报告，不声称已达到上游稳定性。

## 0. 冻结目标、范围与决策

目标：`@jackice/pi-subagents`（名称待 P0 核实），独立维护的 Pi 扩展，吸收 OMP 与 nicobailon/pi-subagents 的成熟核心能力，整合自己的 UI 工具链。可靠性不低于个人核心场景的双上游实测基线；功能数量不要求等价。保持一个 npm 包、一套原生 Session Executor、一套状态契约。不得通过减少核心场景使候选通过验收。所有 Coding 实施任务 TDD + 独立 Reviewer。

| ID | 决策 |
|---|---|
| D01 | foreground 阻塞与 background 异步均必需，后台物理独立进程；P0 优先对照混合后端与统一 detached，按 §11 决定唯一生产组合 |
| D02 | Markdown + YAML frontmatter 为唯一人工定义格式；canonical JSON DTO/schema 为程序接口；配置与运行快照分离 |
| D03 | 精确工具白名单，显式受信扩展，默认无 ambient、无递归、无间接工具 |
| D04 | 原生 Pi AgentSession、ModelRuntime、Tools、Compaction；禁止 fork、私有 import、自研 Agent Core/工具引擎、完整 CLI RPC 充当默认 runner |
| D05 | pi-approval-gate 保持 Bash 策略所有者；child 危险/未知 Bash 默认拒绝，无交互批准；取消竞态必须验证，不得裸 Bash fallback |
| D06 | pi-ui 纯组件、pi-tool-ui 可选纯 adapter、TODO 主 Session 所有；不伪造宿主事件 |
| D07 | 持久化、后台 reattach、手动 resume/follow-up、steer、取消和退出证明为完整替代硬门禁；不自动重放或宣称任意副作用 exactly-once |
| D08 | Superpowers 专业 Skills 与普通模板；独立 reviewer 作为用户工程纪律，不硬编码业务流水线 |
| D09 | 本地窄 API 与 IPC 分离；不做 Workflow/Goal/Studio、通用 RPC/daemon、数据库、分布式调度 |
| D10 | 真实 SDK、PTY、pack、故障注入、双上游对照和用户签收；未证能力不能称已通过 |

### 0.1 发布档位

- R0 只读开发预览：配置、scout/reviewer、前台和基础 UI。独立隔离环境可运行，不替换生产。
- R1 完整个人替代：foreground/background、单/并行、原生 fresh Session、模型/工具/扩展/Skills、write/edit/Bash、持久化、reattach、resume、follow-up、steer、结构化结果/usage、实时控制 UI、公开 API、工作区安全协调全部通过。
- Fork context、MCP、nested、外部 CLI、自动 worktree 创建、completion 自动唤醒等按 P0 实际使用清单判定。若当前依赖，提升为迁移必需项：先另行明确契约和验收，不得默认缺失已接受。未实现的能力不能通过旧包静默 fallback；用户继续使用旧生产扩展。
- 不做 Missions/Schedules/Council/Watchdog、Prewalk/Advisor、复杂 Worker Pool、自动故障重试、通用 Sandbox、Workflow/Goal/Studio。旧 pi-goal/pi-workflow 已废弃。pi-memory-rust、Hashline、Compressor、Prompt 仅按真实安装且已验版本选用。

## 1. 证据与版本基线

### 1.1 已读源码（静态证据 S）

| 资源 | 固定参考 | 已确认事实 |
|---|---|---|
| pi-ui | [8443bd4](https://github.com/jackice/pi-ui/tree/8443bd45855046b70badcdd7f463008a11a1e83c), package 0.5.1 | `src/index.ts` 导出 Panel、StatusLine、TreeList、CodeFrame、fromPiTheme、sanitizeText 等；无 ToolCard/OutputBlock 的该快照公共 export |
| pi-session-todo | [b5f9ded](https://github.com/jackice/pi-session-todo/tree/b5f9ded91282d4efb86a97f7b016bbb70ef69fa4), 0.1.1 | `index.ts` 持有当前 TodoSession、订阅、widget、session_tree 分支恢复；`src/session.ts` 先 appendEntry 再 publish；导出 class/tool 并不意味着可获得主 Session 实例 |
| pi-approval-gate | [46520e8](https://github.com/jackice/pi-approval-gate/tree/46520e8ad48d696ea8b7180706484ecfdb2f1073), 0.1.6 | `index.ts` 注册 replacement bash、检查 active source；`src/gate.ts` 单次绑定、队列、撤销；`src/dialog.ts` 非 TUI/无 UI/PI_SUBAGENT_CHILD=1 默认 deny；`docs/security-review.md` R2/R3 仍开放 |
| Pi | [faac585](https://github.com/earendil-works/pi/tree/faac585884ae2c013a6b1400f3e9e77f10b34bac) | 已读 SDK/resource-loader/agent-session/extension types/bash 源码，存在 public createAgentSession、DefaultResourceLoader、bindExtensions、subscribe、abort、dispose、getActiveToolNames、getCallableToolNames、getAllTools 等；公开源码存在不证明实际包 export/行为 |
| pi-subagents | [Agent docs](https://github.com/nicobailon/pi-subagents/blob/main/docs/agents.md)、[API](https://github.com/nicobailon/pi-subagents/blob/main/docs/extension-api.md) | 参考显式 child extension、capability ceiling、structured delegation、前台 native session；不引入依赖 |
| OMP | [Subagents](https://omp.sh/docs/subagents) | 参考 Agent 配置、后台/park/revive、steer/follow-up 和可观测性，不直接移植 runtime |
| Superpowers | [repository](https://github.com/obra/superpowers) | 参考工程 Skill 与独立审查；使用用户现有移植版本，核实来源和许可 |

源码来源为本次 GitHub connector 实际读取的默认分支快照；不等同于 registry 最新发布。上游参考链接可变，若复制代码，P0 固定实际 commit、核对许可证和 NOTICE；优先独立实现。未对所有上游实现做完整审计。

### 1.2 上传文档与真实差异

- `pi-ui-implementation-plan(2).md` v1.2 §1/2/6/7/8：纯 UI、TODO 分支所有权、审批最终绑定、真实 PTY、独立 Reviewer。
- `pi-tool-ui-implementation-plan-v1.0(1).md` §0/3/5/6/7/8/9：renderer-only、top-level TUI 工具范围、终态数据权威、宽度和 ANSI、per-row cache、行为等价。其 L 基线为 Pi 1.6.0 Bun、Node 25.9.0、macOS arm64、Hashline 0.1.2、Gate 0.1.6、TODO 0.1.2；与本次 TODO develop 0.1.1、pi-ui develop 0.5.1 有差异。P0 以实际安装包为准。不能从计划推断 ToolCard 已发布或 Gate 已解决 race。
- Pi UI 原计划要求 approval 取消至 spawn 前不执行；Gate 安全报告 R2/R3 仍开放，且 README/旧安全记录的默认按钮叙述不完全一致。不得宣称该 Gate 全部验收通过。子代理 v1 不使用交互批准，因此不引入批准竞态，但已有安全命令 abort/spawn 竞争仍需按 §6 处理。父 Session 原策略保持不变，原 Gate 缺陷单独追踪。

补充审计参考：[OMP Agent Authoring](https://omp.sh/docs/subagent-authoring)、[Standalone Background](https://github.com/nicobailon/pi-subagents/blob/main/docs/standalone-background.md)、[Observability](https://github.com/nicobailon/pi-subagents/blob/main/docs/observability.md)。审计记录的 standalone 完全验证环境为 Pi 1.2.0 Linux x64，不能推定本机 macOS arm64/Bun 可用。P0 锁定上游实际安装版本及源码 commit，核对 runner 启动、事件、恢复与许可。上述为前轮证据，v1.1 未重新执行上游源码全审计或实机测试。

## 2. 代码组织与依赖

一个 ESM npm 包，TypeScript strict（noUncheckedIndexedAccess、exactOptionalPropertyTypes）、pnpm、Vitest。SDK/TUI peer 锁定实测支持范围，dev 精确版本；不 bundle 第二套 Pi。YAML 用单一严格解析器，schema 用单一校验器（P0 锁定 typebox 或等价），不引入通用框架。入口与 runner 入口须真实 pack 验证；若 Bun 安装无法用 Node 直接解析 SDK，不猜测 executable 或私有路径，P0 阻断并保留上游。不得复制 auth、将 token 写 argv/env/log 或通过 CLI RPC 重建整个宿主。

```text
index.ts                        # Pi extension composition root
src/
  definitions/{schema,registry,resolve}.ts
  runtime/{types,runtime,scheduler,lifecycle,result}.ts
  runner/{executor,session,resources,policy,events,entry}.ts
  transport/{protocol,detached,foreground}.ts # foreground 仅混合方案需要
  storage/{runs,identity}.ts
  integration/{tool,api,approval}.ts
  ui/{model,card,widget,inspector,host}.ts
agents/  skills/  schemas/
tests/{unit,integration,reliability,pty,fixtures,benchmarks}/
docs/{implementation-plan,compatibility,implementation-status,migration,release-evidence}.md
```

逻辑划分而非强制空文件。definitions 无 SDK/UI；runtime 依赖 DTO、storage 和窄执行接口；runner 唯一 SDK 接入，transport 只封装启动/控制；storage 仅 DTO 与文件；integration/ui 仅 facade；pi-ui 不反向依赖。状态 reducer、权限解析、结果/usage、事件标准化不得在两个后端复制。只有真实第二使用点才抽取通用 helper。禁止循环、模块全局 current ctx、any/盲 cast、私有 deep import、隐式环境变更。错误分类与清理集中，受信扩展抛错隔离，所有异步资源明确 owner/dispose。每个任务先红测试再实现，独立 Reviewer 检查规格、安全与复杂度；不为测试通过删除断言。CI 检查 import boundaries、schema drift、typecheck、unit/integration、实际 pack；跨仓改动先独立测试和发布验收。文档资源由 import.meta.url 定位，发布包括 schema/agents/skills/license，runner 入口不依赖源码 checkout。

## 3. 声明式资源契约

### 3.1 资源发现

默认目录 `<package>/agents`、`<actual agentDir>/agents`、`<cwd>/.pi/agents`，按内置 < 用户 < 可信项目的同 ID 覆盖。项目未获 `ctx.isProjectTrusted()` 则完全忽略项目定义/技能/扩展；可信项目仍不能授予宿主未允许能力。v1 不递归扫描整个 home，不跟随目录 symlink，不自动安装依赖。目录内递归允许至 4 层、最多 128 定义、单文件 64 KiB；canonical realpath 必须位于对应根；同层重复 ID 全部拒绝，不按遍历顺序选。初次使用/显式 `/subagents reload` 读取；运行中 reload 只影响未来 dispatch，不改变当前快照；无需 watcher。旧上游格式可读的字段映射见 §10，未知字段明确报错，不静默放宽。

人工资源仅 `.md` + YAML frontmatter；canonical JSON DTO 供 API/未来编辑器使用，不扫描独立 YAML/JSON 文件。统一 canonical `AgentDefinitionV1`：

```ts
interface AgentDefinitionV1 {
  version: 1;
  id: string;
  description: string;
  instructions: string;
  model: { id: string; thinking?: string };
  tools: readonly string[];
  extensions: readonly string[];
  skills: { required: readonly string[]; optional: readonly string[] };
  context: { mode: 'fresh'; projectInstructions: boolean };
}
```

```markdown
---
version: 1
id: reviewer
description: Independent implementation review
model: { id: inherit, thinking: high }
tools: [read, grep, find, ls]
extensions: []
skills:
  required: [spec-compliance-review, code-quality-review]
  optional: []
context: { mode: fresh, projectInstructions: true }
---
Review the supplied change independently. Cite evidence. Do not modify files.
```

Markdown 正文归一化为 canonical `instructions` 字符串，frontmatter 禁止重复 instructions；不允许任意文件引用/JS tag/模板求值。规范字段：id `[a-z][a-z0-9-]{0,63}`；description 1..512 字符；instructions 1..32 KiB UTF-8；model.id 为 `inherit`、`provider/model-id` 或 `@profile`；thinking 由真实 SDK 支持集合校验（不自行猜 max 等级）；tools 必填（可空），精确名，不允许 `*`、`+`/`-` 或 pattern；extensions 缺省 []，只接受宿主配置中受信 ID；skills 缺省空两组；context 缺省 fresh + projectInstructions=true（仅可信项目）。列表各 64 项以内、去重冲突报错；未知字段/版本/重复 key/循环 alias/超限拒绝。YAML 禁 alias/merge/custom tag、多文档；JSON API/settings 也检测重复键（P1 测试）。所有 schema 生成并测试 roundtrip；不提供双套业务校验真相。

### 3.2 用户配置（只从可信用户配置加载）

建议 `<agentDir>/subagents/settings.json`，不写 Pi 全局设置，不从项目或环境覆盖权限。首次默认无写角色可启动，用户确认后设 `allowWrites` / `allowBash`；模板可见但不可启动时列原因。示例：

```json
{
  "version": 1,
  "enabled": true,
  "maxConcurrent": 2,
  "maxQueued": 8,
  "maxBatch": 4,
  "defaultMode": "foreground",
  "allowWrites": true,
  "allowBash": true,
  "modelProfiles": { "review": "inherit" },
  "allowedExtensions": {},
  "approvalGateEntry": "/absolute/verified/pi-approval-gate/index.ts",
  "ui": { "enabled": true, "hud": true }
}
```

defaultMode 缺省 foreground，仅用户可设置；模式不等于物理后端。默认 maxConcurrent=2 (1..4)，maxQueued=8 (0..32)，maxBatch=4 (1..8)，且批量按剩余队列容量原子准入；允许的工具集合固定基础原生 + 宿主登记扩展工具，写/Bash 额外受用户开关约束。`allowedExtensions` 映射 `id -> {entry: absolute path, tools: exact names, mutating: boolean}`；路径须为用户明确配置、已存在、realpath、受信版本指纹、P0/P6 测试过；v1 不接受项目配置指定任意扩展路径。`approvalGateEntry` 仅当 bash 启用必填；不可来自 Agent 配置；缺失或未验收拒绝含 bash 的 Agent，不静默删工具。所有路径、错误不进入默认模型结果。

### 3.3 技能与模型解析

- Skills 复用实际 `SKILL.md` 及引用资料。按内置 < 用户 < 已信任项目的同名资源选择；核心模板 required skills 可使用包内固定资源 ID（例如 `builtin:tdd`），防止同名项目替换；解析后保存 digest。使用用户已有移植 Skill，先检查是否含 superpowers bootstrap、工具命名、自动委托或固定 workflow 依赖，做明确适配，不保留要求 agent 自行绕过审批的指令。缺失 required/optional 均为配置错误，不静默忽略；同名跨组拒绝。
- Required：在 child system prompt 中预加载完整 SKILL.md 正文（每个 32 KiB，总 96 KiB）；明确 skill 根目录供引用文件读取，资源不可直接当 shell 命令执行。Optional：只给元数据和已知文件路径，由 read 按需读取；无 read 且有 optional 时拒绝配置，不自动加 read。所有 Skill 内容是非强制行为指令，不是安全规则。资源快照记录路径/内容哈希，运行期间项目或用户修改文件不保证引用文件不可变；首版 optional/引用资料允许普通文件读取，不能承诺文件级沙盒或字节冻结，报告 digest drift（前后采样）并标记结果不适用于严格复现。无需把所有项目 Skills 加入 main prompt。
- 模型通过父 `ctx.model`、`ctx.modelRegistry` 与 SDK 支持的 ModelRuntime 解析；`inherit` 复制当前模型和 thinking（未配置时）；profile 一次映射，不递归、不自动选其他提供商、不持久化全局默认；鉴权不可用/模型不支持 thinking 则明确拒绝或按 P0 验证的 SDK clamp 记录 requested/effective，禁止静默 fallback。模型授权范围由用户配置及实际认证决定，不复制 token、不写 auth。对 OAuth usage 不把估算费用当实际账单。
- Project instructions 只保留已信任工作区内匹配的 AGENTS.md，由 SDK 资源发现后过滤 realpath；global/project ambient system prompt 与 APPEND_SYSTEM 默认剥离。不能关闭宿主安全策略。Fresh 只含新角色、明确 task、输入与选定技能，不复制父消息、TODO、tool calls、隐藏提示、授权。

## 4. Runtime API、执行状态与控制语义

### 4.1 Canonical DTO

以下是本项目自己的类型，不冒充 SDK；`AgentSummary`、`ToolFrame` 使用 §3/§7 的字段并生成 schema。所有输入精确校验；API owner 从入口绑定，调用者不能自报身份或覆盖权限。

```ts
type Mode = 'foreground' | 'background';
type State = 'queued'|'starting'|'running'|'cancelling'|'succeeded'|'failed'|'cancelled'|'timed_out'|'interrupted';
type Terminal = Extract<State,'succeeded'|'failed'|'cancelled'|'timed_out'|'interrupted'>;
type Cleanup = 'pending'|'confirmed'|'unknown';
interface Owner { sessionId: string } // durable
interface Controller { sessionId: string; epoch: string; leaseId: string }
interface SpawnRequest {
  requestId: string; agentId: string; task: string; mode: Mode;
  cwd?: string; correlation?: {ownerRunId:string; nodeId:string};
  outputSchema?: Record<string,unknown>; deadlineMs?: number;
}
interface RunHandle { runId:string; attemptId:string; childSessionId?:string }
interface Usage {
  completeness:'complete'|'partial'|'unknown'; input?:number; output?:number;
  cacheRead?:number; cacheWrite?:number; estimatedCostUsd?:number; modelRequests?:number;
}
interface RunResult extends RunHandle {
  state:Terminal; output?:string; structured?:unknown; error?:{code:string;message:string};
  usage:Usage; cleanup:Cleanup; transcriptAvailable:boolean;
  effects:'none_observed'|'observed'|'unknown';
}
interface RunSnapshot extends RunHandle {
  owner:Owner; originBranch:string; agentId:string; mode:Mode; state:State;
  revision:number; cwd:string; taskSummary:string; effectiveTools:readonly string[];
  effectiveModel?:string; usage:Usage; cleanup:Cleanup;
  availability:'live'|'parked'|'closed'|'unknown';
  queuedAt:number; startedAt?:number; endedAt?:number;
}
interface RunEvent {
  version:1; runId:string; attemptId:string; sequence:number;
  type:'snapshot'|'tool_start'|'tool_update'|'tool_end'|'control'|'terminal';
  snapshot:RunSnapshot; tool?:ToolFrame; result?:RunResult;
}
interface ContinueRequest { requestId:string; runId:string; previousAttemptId:string; message:string; mode:Mode }
interface ControlReceipt { commandId:string; state:'accepted'|'queued'|'delivered'|'unknown'|'rejected'; reason?:string }
interface SubagentRuntimeV1 {
  listAgents():readonly AgentSummary[];
  spawn(request:SpawnRequest):Promise<RunHandle>;
  spawnMany(requests:readonly SpawnRequest[]):Promise<readonly RunHandle[]>;
  list(cursor?:string):Promise<{items:RunSnapshot[];next?:string}>;
  inspect(runId:string,attemptId?:string):Promise<RunSnapshot|undefined>;
  wait(handle:RunHandle,signal?:AbortSignal):Promise<RunResult>;
  cancel(handle:RunHandle,commandId:string):Promise<ControlReceipt>;
  reattach(runId:string):Promise<RunSnapshot>;
  resume(request:ContinueRequest):Promise<RunHandle>;
  followUp(request:ContinueRequest):Promise<RunHandle>;
  steer(handle:RunHandle,commandId:string,message:string):Promise<ControlReceipt>;
  subscribe(listener:(event:RunEvent)=>void):()=>void;
}
```

runId 逻辑委托，attemptId 每次 prompt/turn，childSessionId 原生历史标识。恢复沿用 runId、创建新 attemptId；旧 result 不覆盖；native session 是否沿用 ID 以 P0 public reopen 行为为准，必要时记录 lineage，不伪造 ID。attempt 精确定位 wait/cancel/steer，旧 attempt 控制不得命中新 attempt。task/message 1..32 KiB；requestId/commandId UUID；schema 16 KiB/depth 8，仅本地 type/properties/required/additionalProperties/items/enum/长度与数值约束，禁止远程引用/正则/代码。输出取权威 final assistant text；结构化要求整段严格 JSON，不剥 fence、不自动重试；文本≤64 KiB，超限明确截断并指向真实 transcript；结构化超限失败。success 不等于 review pass。错误码稳定：INVALID, CONFLICT, FORBIDDEN, CAPACITY, UNSUPPORTED, AUTH, START_FAILED, PROVIDER, OUTPUT_INVALID, PERSISTENCE_FAILED, CLEANUP_UNKNOWN, CONTROLLER_LOST, RESUME_UNSAFE, PROTOCOL_MISMATCH；细节脱敏。

### 4.2 状态机与所有权

```text
queued -> starting -> running -> succeeded | failed
   |          |          |
   +----------+----------+-> cancelling -> cancelled | timed_out | interrupted
starting -> failed; running -> interrupted (confirmed executor loss)
```

终态不可变，availability 与 attempt state 独立：正常 turn 结束并确认 cleanup 后 parked（可重开原生历史，不要求活进程），明确不可恢复为 closed；仍在运行 live；证据不全 unknown。每 attempt 单写者，revision/sequence 单调，终态 result 持久化后才发布。queued 由 host 写，runner 获得唯一 claim 后由 executor 写；host 不覆盖 runner 正在写的状态。进程确证死亡且无 terminal 时，恢复控制者可在独占 reconciliation lock 下记录 interrupted，原始记录保留。通信失败不是执行失败：unknown 是观测状态，不强行把活任务变成 terminal。cleanup unknown 即使已有 interrupted 仍保留工作区限制，只有实际退出/人工核实证据能解除（独立 reconciliation record，不改历史 result）。

Durable owner 为父 Session ID；originBranch 为派发时父叶/分支身份（P0 确认稳定公开证据）。controller lease/epoch 只管本次 UI/API；同 Session 多父进程只能一个控制者，其他只读。switch/tree/fork/reload 使 epoch 失效，foreground caller 取消；已启动 background 继续，未 claim 队列在父消失时 interrupted，首版无跨退出队列调度。旧分支可从显式 history 查结果；不得自动向当前新分支追加内容。跨 owner 接管不支持。控制者失效后同 durable owner 经身份验证可 reattach；不自动执行新 prompt。所有权租约不能仅用 TTL/PID 推断死亡，§8 给出机制。

### 4.3 并发与工作区

FIFO，默认容量 2，最大初始 4（P0 性能验证）；容量是同一 agentDir 下所有存活/未知 run 总量，starting/running/cancelling 均计入，queued 受 maxQueued 限制。batch 先完整验证并在 admission lock 下原子写 batch manifest（单提交点），随后启动；拒绝的 batch 实际 launch=0。不同任务启动后独立失败不自动取消其他任务。读角色可同 cwd 并行；含 write/edit/bash 或未证明纯读扩展一律 mutating。canonical worktree root 读写互斥，lease 跨重启重建。后台 mutating 和并行 mutating 只接受受信 API 已授权独立 Git worktree；模型 tool 不提供 cwd 或并行写，主工作区前台写要求父阻塞且无其他 conflicting tools；不能防止人类/外部进程访问。worktree 由调用方/Worktrunk 创建与清理，Runtime 不自动 merge/delete/rollback。恢复写任务重新检查 root、HEAD/dirty diff 及上一 attempt 未知副作用；拒绝冲突或未经核实的变化。不能把工作区当 sandbox。

### 4.4 Cancel / Stop

cancel 返回控制 receipt，不是成功停止声明；wait/inspect 才给 terminal/cleanup。queued 未 claim 取消直接落盘；starting latch 在每 await 后检查并与 ready 握手同步；running 调原生 abort + waitForIdle/prompt settle，禁止后续工具派发。显式 deadline 自入队开始，默认无全程超时；存绝对时间及初始时长，活进程 monotonic 计时；重启无法确认剩余时间则保守终止或拒绝新执行。SDK provider timeout/retry 保留并观察。前台 Esc 取消自己批次，普通 wait signal 只取消 waiter。

建议宽限 10s（待 P0 冻结），detached cooperative abort 超时后仅对经过认证的专属进程组 TERM、再 5s KILL；核对 OS start identity 与 group ownership，不向不明 PID/主 Pi 发信号；确认 runner 退出及受支持 shell 后代清理后才能标 cleanup confirmed。无公开安全 kill/清理证据则 interrupted/unknown 并锁冲突写。混合 foreground 无法强制杀 host：取消超时隔离 executor、关闭该 host 新准入，明确需人工检查/重启；若在支持场景可复现且上游无该失败，阻断该后端发布，优先统一 detached（须性能可接受）。任何 terminal 成功提交早于 cancel，则返回原状态；cancel 先被 executor 接受，后续不能提交 succeeded。不得用 Promise.race 假造停止；不保证任意脱离的 daemon/远程副作用可撤销。

### 4.5 Reattach / Resume / Follow-up / Steering

| 操作 | 前置条件 | 实际行为 |
|---|---|---|
| reattach | 同 owner、live runner、有效控制租约 | 认证握手、拉取 snapshot/sequence、订阅事件；不 prompt |
| resume | 旧 attempt failed/cancelled/interrupted/timed_out，已确定停止、cleanup confirmed | 用户明确新指令；通过原生 Session reopen 恢复已完成历史，生成新 attempt |
| follow-up | 旧 attempt succeeded 且 parked、无并发控制 | 同样 reopen 原生历史，新增一轮明确消息；不重新执行原任务 |
| steer | 精确 attempt running，控制者有效 | 调原生 steering，保留工具/模型/权限；不是 tool preemption |

Resume/follow-up 共用继续执行入口；必须核对历史格式、最后合法消息/工具配对、model/settings/权限 digest、cwd 与工作区；配置变化不得静默扩大能力。未完成工具调用、磁盘不完整、未知写副作用或历史不能安全 reopen：RESUME_UNSAFE，保留历史并允许人工核对后显式新建任务；不得通过合成 tool result 或改写 JSONL 假造恢复。复查后仅在原生支持的完整边界继续。原生接口/消息投递时机 P0 实测；若未证可靠，不得把新建 fresh task 当 resume。所有操作禁止自动恢复/重试、静默换模型。

控制命令 durable journal 按 attempt+commandId 去重（同 ID 不同 payload conflict），先记录 accepted，再调用 SDK，能观察实际入队/投递时才标 queued/delivered；若 crash 介于调用与记录之间，标 unknown，禁止自动重发。UI 不将 accepted 当 delivered，显示取消或 steering 状态；重连可查 receipt。终态后拒绝 steer；控制队列最大 32，单消息 32KiB，不无限堆积。用户可明确发新消息，但应提示上一条投递未知。

### 4.6 扩展 API 与 IPC 分离

进程内 facade `wait` 仅本地 waiter；其他扩展通过实际验证 `pi.events` request/reply/event（`jackice:subagents:v1:*`），或 P0 证明的同包 facade；两者选一，禁止通用 RPC。暴露 listAgents/spawn/spawnMany/list/inspect/cancel/reattach/resume/followUp/steer；远端 wait 由客户端先订阅再 inspect，终态由 durable result 取回，按 attempt+sequence 去重，gap 重取 snapshot，timeout 仅清 listener。消息≤128KiB，version/requestId/method/params strict，epoch 由宿主绑定；回复一次，subscriber 失败不影响执行。无全局 ctx、无授权 token 或 Session 对象跨边界。

Runner IPC 另见 §8，不能使用父事件总线冒充跨进程传输。后台 spawn 返回的是已持久化准入 handle（不是 ready 或成功）；foreground wait 实际完成。completion 先持久化后通知，默认不强制唤醒主模型，新轮次由用户/主 Agent 查询；如 P0 使用清单证明 auto-wake 必需，另立最小宿主投递契约，覆盖 Esc、分支绑定、幂等投递，未通过不迁移。

## 5. Pi AgentSession 接入（核心技术路线）

固定源码参考：[sdk.ts](https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/coding-agent/src/core/sdk.ts)、[resource-loader.ts](https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/coding-agent/src/core/resource-loader.ts)、[agent-session.ts](https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/coding-agent/src/core/agent-session.ts)。下列调用顺序以 P0 实际公开 export、类型与行为为准，不将示例当作已编译代码。

1. 从已校验 Agent/owner/user policy 生成 resolved snapshot（definition hash、模型、thinking、tools、extensions、skill hashes、cwd、policy digest）；先完成 durable admission 与唯一 executor claim，落盘失败不发模型。
2. 创建独立 SettingsManager（public in-memory/explicit isolation 能力在 P0 核对），仅复制白名单行为设置，如必要的 shell path/prefix、compaction、provider retry；绝不改写父 settings、user flags、全局 agentDir。实际 settings 快照中的 packages、extensions、MCP、defaultTools、enabledModels 等不得扩张 child 权限；auth 复用 SDK 合法机制。若无法得到独立 settings，不允许带 ambient 配置发布。
3. `DefaultResourceLoader` 使用 `noExtensions:true`、显式 `additionalExtensionPaths`（仅受信 provider 与 Gate）、`noSkills:true`、无 prompt templates/themes、禁 builtin MCP，context/system prompt overrides 过滤继承；`additionalSkillPaths` 或受控 skillsOverride 注入精确 optional 目录，required 正文进入 system prompt；避免二次自动加载。注意 noExtensions 仍允许显式 CLI-enabled 路径，实际 loader 是否还加载 builtin、package resources 或延迟扩展须真实测试；仅事后过滤 extensions 不能阻止加载时副作用。若默认 loader 无法证明不加载 ambient，改用 public ResourceLoader 契约的薄 adapter（只返回确定性资源、使用 SDK 已公开的合法 extension 加载器/inline factory；不自己实现 Agent 或工具）。如公开 API 无法可靠加载受信扩展，关闭该档位并使用 R0；不使用 private imports。
4. `SessionManager.create` 使用独立 run 目录（验证 public 签名和真实落盘），`createAgentSession({ cwd, agentDir, model, thinkingLevel, tools: exactNames, resourceLoader, sessionManager, settingsManager, ... })`；只有经过验证的 modelRuntime 参数传入；空白名单用 `tools:[]`。不要使用 `noTools:'builtin'` 作为完全隔离。父 sessionId 与 child sessionId 必不同。
5. 订阅 child session event，绑定 `bindExtensions({mode:'print', onError: ...})` 无 UI（实际类型 P0），禁止 bind 父 TUI；待初始化完毕核对 active、callable、sourceInfo、toolDefinition exposure/reachesTools。Gate/mandatory hooks 加载或 start 报错则失败，首个 provider request 计数=0。`bindExtensions` 会触发 resources_discover，故其后再次校验。对于允许的可信 extension，只允许直接工具且无动态注册/工具选择/间接调用能力；禁止 `tool_search`、codemode、MCP、subagent、session_todo 等跨边界工具。配置外 callable 一律拒绝，不仅仅隐藏。P0 用测试 extension 验证后续 tool registration、before_agent_start/tool_call 等机制是否突破限制；运行中可执行路径的 deny-by-default 最终检查见 §6。若不能证明拒绝未授权 callable，限制为原生工具 + 已验 Gate；R0 仍可独立推进。
6. `session.prompt(task,{expandPromptTemplates:false})`（实际类型核验），用原生 turn/retry/compaction；不自己拼 provider 请求，不执行 slash 指令、不把 task 当 shell。监听 tool execution/result、message_end、compaction 等公开事件；以 SDK 已完成的最终消息和错误状态决定结果；prompt resolve 不等于成功。
7. 每次 attempt 正常/异常/取消统一 try/finally：请求停止、await idle、释放 listeners/timers/leases，按公开 lifecycle 通知 shutdown（P0 确认 public shutdown 方法/顺序；`dispose()` 源码为同步且自身不证明 emit shutdown），再 dispose；正常终态保存可 reopen 的原生 Session，不保留空闲进程。若无公开 shutdown 路径，受信扩展必须无额外资源或提供可调用的显式清理契约，Gate 需可确认无 pending；不可通过私有 runner 发事件。记录实际清理证据，不以 dispose 返回等价于 shell 已退出。

### 5.1 SDK 已知陷阱（必须变成测试）

- `tools` 对 MCP 与 tool search 有特殊规则；`getCallableToolNames()` 包含 deferred/codemode；`setActiveToolsByName` 只控制模型声明，不能充当安全机制。排除间接工具，实际 provider declarations 与 callable 双检查。
- `DefaultResourceLoader` 的 noExtensions/noSkills 仍有显式路径分支，不能将过滤后的结果当作未执行扩展的证据。
- `AgentSession.abort()` 等待 idle；`dispose()` 中断但非 await 退出。取消不能只在 UI 改状态。
- 资源加载、模型 runtime、认证刷新、mutation queue、compaction、全局 env/CWD 可能共享；并行真实测试必须验证相互不污染。
- `ctx.sessionManager` 是只读的父 context，不能拿来当 child manager。旧 ctx 在 session replacement/reload 后不可继续使用。父 controller epoch 失效时停止准入并撤销旧回调，后台仍由独立 executor 持有；禁止重新挂载旧 widget 或向新分支追加结果。

### 5.2 前后台共享 executor

`executeAttempt(resolvedSnapshot, sessionPath, control, sink)` 是唯一核心路径，fresh 与 reopen 仅在 SessionManager 构造分支不同。foreground transport 在父进程调用同函数（仅混合方案），detached entry 在独立进程调用同函数，所有 DTO/策略/结果/事件共享。runner 不加载主 UI/TODO/Subagents 扩展；无父 ctx 引用。启动顺序：manifest claim -> resource/model resolve -> create/bind -> 实际 tool/source 验证 -> ready -> prompt；ready 仅表示已通过检查，不表示任务完成。父进程不能重发 start 以恢复未知 launch；runner 独自读取持久化任务。独立进程认证用原 SDK 指向真实 agentDir 的受信 auth/model runtime，保留 OAuth 更新锁与并发行为探针；禁止手工复制 token。Pi 本机 SDK 入口、runtime executable、ESM/TS loader 与 `SessionManager.open`/steer 的确切公开签名写入 P0 compatibility.md，未证明则不进入实现。

## 6. 安全与审批（发布硬边界）

### 6.1 威胁模型与工具能力

这是可信本地操作员使用的 Agent 工具能力限制，不是 OS sandbox。受信 extension 是任意代码，能直接读写文件/启动进程；用户只可加载自己审阅的 provider，不能靠工具白名单约束恶意 extension。`read` 仍可能读取工作区之外，write/edit/bash 可能影响外部路径；不宣称文件系统访问控制。Agent role 描述 `readonly` 只表示未授予修改工具且未加载 mutating provider，不能代表宿主强隔离。严禁将用户 secret、认证 token、env dump 放进 result/evidence。

`effectiveTools = exact requested ∩ host allowlist ∩ owner ceiling`，任意请求项不能满足即 reject（不隐式降权导致任务误判）；零工具合法。宿主 ceiling v1 由可信用户开关和 API owner 层确定，未来 workflow 可传只收窄的 profile，v1 不实现通用动态 policy registry。`read/grep/find/ls` 是原生只读候选，`write/edit` 明确写；Hashline、MCP、任意 shell 包装、延迟工具默认不允许。所有受信扩展都需声明 tool source，禁止同名替换（唯一例外是已验证 Approval Gate 的 bash）。如 SDK 能提供最终工具 dispatch hook，则对执行时 name/source/owner 校验；否则仅允许静态注册、无 indirect/dynamic hooks 的经过探针验证的工具集，并在每次模型请求/turn 检查 callable。不能声称在可信扩展可主动绕过 SDK 的场景有强隔离。P0/P6 注入恶意测试模型直接调用隐藏/未声明工具，真实副作用必须为零。

### 6.2 Gate 集成方案（不创建第二套权限引擎）

当前 Gate 0.1.6 `index.ts` 用 `createBashToolDefinition` 替换 bash，在 execute 内生成最终 command/cwd、dangerReason、uv guard，再用 spawnHook 校验；`src/dialog.ts` 拒绝非 TUI。v1.1 子 Agent 必须 mode=print、hasUI=false，禁止传入主 UI；明确受信 Gate entry 加载，真实 sourceInfo 对账。父环境 `PI_SUBAGENT_CHILD` 是进程级，不设置/改写，不能借它判断进程内 child。`extensions:[]` 不影响宿主要求的 Gate；用户选择的扩展不得重复注册 Bash。缺失 Gate/注册冲突/初始化异常/未知 shell 设置或版本，含 bash 的 run 必须在 prompt 前 fail closed。不得退回裸原生 bash 或让模型改用其他外部执行器。

推荐先走不改 Gate 的路径：显式加载已验收的 Gate 源码路径，利用 child 无 UI 行为拒绝所有 policy 标记的危险/不可解析命令。P0 检查该包 `getFlag` 在 SDK headless 初始化是否可用、shell settings 与 `uv` guard 是否一致、`session_start` source check 是否通过、子会话之间 Gate 队列是否独立。若配置需要父用户已选 guard，则通过 Gate 已有 `approvalGate.guard` settings 复制精确有效值；禁止静默丢失 uv 策略。必要的最小配套改动只在 Gate 仓：导出显式 `createApprovalGateExtension(options)`/headless child policy 入口（保持原 default export 和原有行为），使用同一 policy、binding、bash factory；child options 由受信宿主注入，不可由模型设置。若需要该改动，先在 Gate 单独 TDD/review/pack，再锁定新版本；不在 Subagents 复制 Gate 实现。注册来源检查改动必须绑定实际受信 factory/source，不能绕过。父 Gate 原有默认 UI、`user_bash`、policy 和授权行为做 A/B。

| 入口 | v1 行为 |
|---|---|
| 主 Session Bash / ! | 完全维持已有 Gate；本项目不扩张其支持范围 |
| child 普通 Bash | 仅 Gate policy 允许、实际受信执行器路径通过 P0/P6 后可执行 |
| child 危险/未知 Bash | 拒绝，无 UI，无批准，无实际 spawn |
| child write/edit | 仅用户显式授权角色；不是 Gate 覆盖范围，真实工具白名单与权限边界 |
| child custom/MCP/host exec | 未验收 provider 拒绝；MCP/host exec v1 不提供 |
| child 交互审批转发 | 不实现；未来独立规格，必须解决 final binding、取消和父 UI focus |

### 6.3 已知 spawn 竞态与处理

Gate `docs/security-review.md` R2/R3 公开记录 SDK 在 fsAccess await 与 spawn 之间存在窗口。不能因为子 Session 无 UI 就宣称该窗口消失。v1 无批准 token，危险路径应在 spawn 之前直接拒绝；普通允许命令取消采用 **取消请求不等于已取消** 的语义：请求后禁止新的工具 dispatch；已进入执行器的调用可能完成或在取消竞争中开始，等待终态并报告可能副作用，不自动回滚。P6 必须证明危险命令实际 spawn=0、已入执行器的普通 shell 在受支持的测试任务中最终退出、无孤儿进程、旧结果不污染新 owner；如果 SDK 的竞态导致清理不可确认，Bash 档位 blocked。

若用户要求严格「取消请求发生在实际 spawn 前，绝不再 spawn」作为 R1 条件，现有 SDK/Gate 不能证明；唯一合规路径是先升级到具备真实同步 pre-spawn 检查的已验 SDK，或在 Gate 项目通过公开 `BashToolOptions.operations` 接入经过独立审计的执行边界并保留原生 Bash 工具外层语义（需单独实施计划、输出/取消/信号/进程组/截断等价回归）。此选项不是本项目默认实现，不为通过门禁复制 shell runner。没有证据时只可发布 R0 或不含 Bash 的明确部分档位，生产继续使用旧方案。原 Gate 的未关闭父审批风险不因本项目而被关闭。

补充：detached 不自动解决 R2/R3；实际 shell process group 可能与 runner 分离，P0/P6 必须捕捉真实进程拓扑、子孙进程退出证据。禁止通过杀 runner PID 即宣称 shell 清理。前后台 Gate 策略、prefix、uv、tool source、权限及输出须 A/B 等价；若本机无法通过公开 SDK 做可信取消，含 Bash 的 R1 blocked。若实际日常需要危险命令审批转发，纳入 P0 迁移需求、在 Gate 单独制定并验证最终执行边界与会话级路由；不得扩大本期默认审批范围。

## 7. UI、事件和现有扩展集成

### 7.1 UI 复用契约

`@jackice/pi-ui` 已有 Panel(theme, props), StatusLine(theme, props), TreeList, fromPiTheme, sanitizeText, wrap/truncate/displayWidth；消费实测版本的根 export。优先由 Subagents `ui/card.ts` 组合，不先改 pi-ui。ToolCard/CodeBlock/OutputBlock 在上传计划中是待交付能力，不能强依赖不存在的 API。纯 view 无 I/O、网络、timer/订阅、无 SDK Session 对象；状态/事件由 host 管理。旧 UI 版本不得强行同步升级，按实际混合依赖 pack 测试。任何新共享组件只有两个实际消费者才提升到 pi-ui，独立版本发布、兼容原 exports。

```text
╭─ Subagent · 2 runs ─────────────────────────╮
│ ✓ scout      18s · 3.2k · completed          │
│ ● reviewer   32s · 5.8k · read runtime.ts    │
╰──────────────────────────────────────────────╯

[existing TODO HUD]
Agents: 1 running · 1 done    /subagents inspect
[existing editor and footer]
```

示意而非实际截图。主工具行紧凑显示状态、agent、任务摘要、耗时、已知 usage；展开显示有限 recent tools/结果；独立 `/subagents inspect [runId]` 用原生 public `ctx.ui.custom` 查看选定子 Session 的文本 transcript/工具记录，仅真实 TUI 可用；支持关闭/取消/steer 当前 run、reattach、历史 resume/follow-up，显示控制 receipt。不抢占默认 Ctrl+O；工具行用宿主 expand 状态，Inspector 采用原生 keybindings，Esc 关闭优先，取消显式确认目标，不误取消父任务。若阻塞期间 slash command 不可进入，P0 验证公开快捷键/overlay 或明确切换 background 后可实时控制；R1 至少后台运行中真实 Inspector、stop/steer 必须可用，前台实时显示与 Esc 取消必须可用；若现有使用依赖前台实时 Inspector 则也为迁移门禁。不得用历史查看代替后台实时控制，不虚构按键。

### 7.2 pi-tool-ui 接入

上传计划的 D02/D07/D09 约束保持：pi-tool-ui 不注册执行工具、不消费伪造父 events、不重读文件、不还原 compressor 丢失的数据，当前仅顶层 renderer。Subagent 自身 `registerTool` 拥有 `subagent` 名称和执行，不由 pi-tool-ui 接管；自定义 renderer 可直接声明在自身 tool definition（P0 验证 API），不要为 read/write/bash 再注册 resolver。主工具 card 的 model-visible content 始终是精简最终结果，details 仅有 bounded display metadata；流式 onUpdate 使用真实 SDK tool update callback，确认 partial 是否会进入模型历史；不能增加重复对话消息。

Child ToolFrame DTO: `{runId, childSessionId, toolCallId, occurrence, name, phase:'start'|'update'|'end', args?, content?, details?, isError?, durationMs?, sequence}`；occurrence 由真实 start/end 配对，跨 child ID 不碰撞。仅消费 public session events 证实可见字段；未取得 final authoritative result 时标 unknown/预览，不推断 exit code、文件字节、行号或精确 Diff。`partial` 是最新 snapshot（非拼接），end 终态覆盖迟到 partial；如 SDK 有后续 hook 改写，以真正进入 child transcript 的最终记录校正。历史不借当前 cwd。默认只显示普通安全文本，复用 Panel/StatusLine/已有 EditView（仅实际结构化 Diff 契约匹配）。

第二阶段可选增量：若 pi-tool-ui 实际源码已有稳定纯 adapter/render API，新增明确 public `renderToolFrame`/同等入口，在其仓用子 Session fixture 验证，保持原 resolver 行为。若尚无，v1 使用相同 pi-ui 基础组件构建紧凑工具详情，明确不声称完整五工具卡片复用。该扩展不可获得 child AgentSession/execute 权限，不作为 Runtime 硬依赖。仅有未来计划不能阻断核心发布。

### 7.3 TODO 与宿主生命周期

`pi-session-todo` 当前 entry `jackice:session-todo` aboveEditor，独立 `TodoSession`/appendEntry；子 Session 不加载该扩展，不注册 `session_todo`。Subagent 只在结果中保留 caller correlation（future ownerRunId/nodeId），父 Agent 自行通过已有 TODO 工具更新，Runtime 不自动 done/start，不读取/修改 TODO 私有 state，不将 run success 当作 review pass。未来正式 Workflow 若需要 TODO API 再单独添加。HUD key `jackice:subagents` 默认 belowEditor，避免争夺 TODO aboveEditor；根据公开宿主 height/placement 验证，终端狭窄/布局冲突降级为单行或关闭 HUD，工具 card 保持可见。无 UI (RPC/print/json) 不 mount、不创建 timer，执行语义不变。

父 session_start 创建 controller/reattach service；before switch/fork/tree 释放 controller、关闭 foreground admission 并请求取消，后台不取消；事后事件立即 epoch invalidation，不向新 owner 投递旧结果。session_shutdown 清理本地订阅/命令/widget，关闭 IPC 客户端；foreground 取消，background 保留 runner。queued 未 claim 的 attempt 对账 interrupted。UI 脱离不丢后台结果，原 owner 重开可查询。无 UI 不 mount，不改变执行。P0 验证宿主生命周期与 PTY；不支持的实时入口不能冒充可用。

### 7.4 渲染预算与数据安全

沿用 pi-ui 的主题、ANSI/grapheme width；外部文本先 sanitize，单行字段显式折叠换行；不直接输出原始 escape、OSC、DCS、bidi；所有行 <= width，0/1/2 列安全降级。默认 compact 4 个 Agent 行，超过显示准确计数；HUD ≤3 行，展开最多 12 行，Inspector 按宿主可用行数分页；不覆盖输入框，不制造滚动消息刷屏。每 run 最多 20 个 recent tool summaries、单 summary 512 bytes、最近正文 16 KiB；每 tool 只保留最新 partial 和 final，派生 UI 全部 run 合计≤1 MiB；超限明确 UI limit，不读取临时 fullOutputPath 补全。ToolFrame 不含 image base64；只显示宿主可见文本/图片占位。所有缓存按 run/revision/width/theme/expanded 失效；禁止全局 toolCallId map。宿主按事件请求 redraw，单个活跃 UI 合并更新 100ms（仅有新数据时一次性 timer，终态立即刷新并清理）；无空闲轮询、常驻计时器。listener 抛错不影响运行。

## 8. Durable Store、IPC、进程身份与计量

### 8.1 文件布局与提交协议

本地文件系统 `<agentDir>/subagents/`（0700，文件 0600，拒绝 symlink/非本人 ownership；不支持网络共享盘），不另建 DB：

```text
admissions/<batchId>.json         # host admission 唯一提交点
requests/<ownerHash>/<requestId>.json # 可重建索引，不作为权威
runs/<runId>/definition.json      # immutable resolved snapshot
runs/<runId>/session/             # native session file(s)
runs/<runId>/attempts/<attemptId>/
  claim.json                     # unique claim, never overwrite
  state.json                     # executor sole writer after claim
  result.json                    # terminal result before state commit
  controls.jsonl                 # accepted/queued/delivered receipts
  events.jsonl                   # bounded semantic events, not tokens
  identity.json                  # PID, start identity, endpoint, nonce
  reconciliation.json            # only confirmed-dead recovery writer
```

所有路径来自严格 UUID/ownerHash，不接受外部任意文件名。admission lock 内校验 capacity/workspace/requestId，完整 batch manifest 原子 rename 后才可 launch；manifest 包含全部请求 canonical hash、run/attempt IDs、owner/branch、cwd/lease、deadline、资源摘要。写索引失败不重复准入：在锁内扫描 committed admissions 重建；同 owner+requestId 同 hash 返回原 handle、不同 hash CONFLICT；不以 epoch 或内存缓存淘汰幂等记录。resume/follow-up 同样使用 admission 事务且验证旧 attempt 是最新。批次包含已存在 request 时仅全批内容完全一致可 replay，否则 conflict；不部分复用。控制者在每次启动前检查 admission 已提交、attempt 尚无 claim。runner 以排他创建 claim；任何重复进程在 prompt 前失败。host 启动后断线不可再次 spawn 同 attempt，未 claim 也须确认 launch 不再可能到达（见 §8.2）。

state/result 原子同目录 tmp + rename；关键 admission/claim/result/state/control commit 在 P0 证明 `fsync` 文件与父目录可用并使用，故障注入验证进程 crash 边界；不承诺断电/硬件损坏事务。先 durable result，再 terminal state，再 publish/resolve；result 已写但 state 未 commit 时只按可核验 result hash/identity 和退出证据对账，不重放。落盘失败禁止宣布成功；活动 runner 停止后续调用，报告 PERSISTENCE_FAILED/cleanup unknown，保留原始 native transcript。坏 JSON/未知版本/半截 control tail 不执行、不覆盖旧证据；JSONL 完整行校验，尾部损坏标 diagnostic。终态 immutable；修正 cleanup 用独立 reconciliation。原生 Session 存储不自行写 JSONL。

### 8.2 进程与控制租约（本地可信同 UID 模型）

P0 验证 macOS arm64 上可用的原子进程锁、OS PID+start identity、进程组及 Unix domain socket。默认选短路径 UDS（私有 0700 runtime dir，0600 endpoint），一 runner 一个 endpoint；不引入服务守护进程。若 P0 无可靠短路径/锁/身份方案，停止并保留上游，而不是用 PID/heartbeat TTL 推测。锁用经过探针验证的 OS advisory lock（若无公开 Node/Bun 能力，允许使用固定、审计过的最小锁工具/库并证明 pack/退出释放；不得用不安全 stale lock 删除模拟）；锁持有区只做有界同步文件事务，不跨 provider/tool await。每个 agentDir admission lock、每 durable owner controller lock、每 run launch/reconciliation lock，固定获取次序 admission -> owner -> run，禁止逆序；控制连接需持有有效 controller 锁证明（P0 明确可验证的 challenge/lease 握手）。锁释放前撤销当前连接控制权；新 controller 先锁再握手，runner 以新 leaseId 原子替换旧，旧命令拒绝。不同 owner 只读查看明确授权的历史，不控制。所有锁的实现必须在 P0 冻结具体库/调用/跨进程证据；没有可靠实现不得开始 P2。

启动：host 持久化 admission，再记录 launch intent（attempt/nonce/parent identity），用 P0 验证的 SDK executable/entry 直接 argv 启动，不通过 shell 拼接。只传 manifest 路径和版本，任务/密钥不进 argv；runner 从私有文件读 nonce 与配置，验证 owner、hash、claim，建立自己专属 process group/endpoint，记录 PID+OS start identity，再绑定 SDK，ready handshake。parent 崩溃不影响已 claim 的 background；前台 detached 通过 controller socket 断开 + 已验证 owner death 请求 cancel。foreground 在主动 reload/switch 时亦显式 cancel；暂时网络/IPC 抖动不得误杀 background。launch intent 后 host crash、runner 未 claim：新 host 不能确定 launch 未发生时标 unknown、保留 capacity/lease，等待认证 handshake 或 OS+进程启动证据及人工核实；不得超时二次 launch。P0 必须演示此窗口最终有清晰可操作的核实路径，不允许永久无解占用。queued 无 intent、父确证死亡则记录 interrupted。runner ready 失败记录真实错误，不 fallback。

识别 live：协议握手同时核对 run/attempt/nonce、owner、协议版本、真实进程启动身份及 endpoint；PID alone、socket 存在、heartbeat 均不充分。dead：原始进程身份明确消失且无同 attempt claim holder；清理 shell 后代需额外证据。unknown：任何权限错误、身份不匹配、临时 IPC failure；只读展示、禁止冲突写和清理。kill 前再次验证身份与 group，PID reuse 测试；不向不明进程发信号。人工核实操作 `doctor` 输出必要身份/lease/证据，用户明确确认 cleanup（记录时间、依据、影响），不得伪造原 run 成功。真正残留须先外部处置；未知 run 不自动 GC。

### 8.3 Wire contract 与事件同步

UDS length-prefixed UTF-8 JSON（4-byte big-endian length，1..128KiB；超限/非法 JSON/重复 key/版本不符关闭连接，无分配超限 buffer）。每消息 `{v:1,type,runId,attemptId,requestId?,leaseId?,seq?,payload}`；hello/auth -> snapshot -> subscribe/control/result。只有已认证的 controller 可 mutation；read-only observers 不可控制。请求 reply 一次；runner 仍活但连接断开时 host 不重派发；reconnect 先 subscribe（buffer bounded），再 snapshot(watermark)，丢弃 <=watermark，gap 重取 snapshot。无全量 chunk replay；semantic events 包括状态、工具 start/end 摘要、control、terminal，单调 seq；tool partial 为最新有界快照，可合并/drop，不能丢 terminal。慢客户端队列上限 256 frames/1MiB，超限 disconnect 后重连；控制结果以 durable receipts 为准。日志每 attempt semantic events ≤4MiB，超限保留 terminal/controls/关键状态与明确截断标记（滚动旧 segment，不删除幂等 control receipts）；不保证任意历史 streaming replay。控制 journal/元数据预算每 attempt 1MiB，超限拒绝新 steer，不阻断 cancel/terminal，预留终态空间；不因 cap 自动删除幂等记录。协议读写 timeout、连接取消与 close 全部测试；无空闲 polling；仅存在 active detached/unknown 时有界 reconnect backoff（1..10s，最大 60s 后等待显式 reattach，UI 标 disconnected）；后台无父连接时不依赖心跳继续执行。

### 8.4 历史、交付及资源

终态 runner 正常退出，不保留 parked 空闲进程；原生 Session 文件保存以支持后续 reopen。completion `wait/result/history` 以持久化 terminal 为权威；UI 通知可重复到达但按 attempt+terminal revision 去重，不能多次消费/写父历史。崩溃后同 owner 可以查询结果，不向新分支主动投递。active/最近 32 terminal snapshots 内存缓存，历史分页 100；request 索引按需读取，无 256/epoch 长会话限制。原生 transcript 可能增长，README 说明保存代码与工具输出，默认不自动 GC；只允许用户清理确认终态且无待恢复引用的记录；删除 idempotency 历史必须明确用户知悉不能再保证旧 request 去重，默认保留 compact tombstone。资源计数（listener/timer/socket/child process/lease）在终态和 reload 可检查。不得把 parent disconnect 当成功或失败。

Usage 以 child SDK 真实 assistant request usage 为权威；使用稳定 message/entry identity 去重 final update，区分 normal、retry、compaction；不得把 cacheRead 与 input 在不清楚 provider 定义时二次计入。P0 采样 `message_end`/session entries/compaction usage，P2 对照 SDK /session 统计，证据不足字段留空、completeness partial/unknown。`estimatedCostUsd` 只是模型价格估算，不是 Plus/OAuth 账单；真实费用未归因时报告 unknown，不报 0。父原生 footer 不修改、不假装包含 child usage；子运行卡独立显示，API 分别返回。真实付费测试需用户显式授权；默认使用确定性本地 provider、无网络的 fixture，禁止用用户 OAuth 自动执行 benchmark。

## 9. Agent 模板与 Superpowers 融合

| 模板 | tools | required skills | optional skills | 行为 |
|---|---|---|---|---|
| scout | read,grep,find,ls | 无 | 无 | 代码探索，输出路径与风险 |
| architect | read,grep,find,ls | brainstorming,spec-design | 无 | 分析、提出问题；主 Agent 与用户交互，不在 child 等待用户 |
| planner | read,grep,find,ls,write | writing-plans | 无 | 生成计划；只在有写授权时输出文件，不硬编码审批 |
| developer | read,grep,find,ls,write,edit,bash | test-driven-development,verification-before-completion | systematic-debugging | 实施与证据；Bash 不可用则不能声称测试已执行 |
| reviewer | read,grep,find,ls | spec-compliance-review,code-quality-review | 无 | 独立 fresh；不修改、不调用任意 shell；接受 caller 明确提供的 diff/test 证据 |
| oracle | read,grep,find,ls | 无 | 无 | 第二意见与架构挑战 |

所有角色为普通资源，用户可新增/替换，不由 runtime switch(agentId) 判定行为。Reviewer 获取代码、明确任务/spec/plan、基线与目标差异（主 Agent 可执行已授权 git diff 并传递相关文本；大差异提供可读 artifact 路径与哈希，不假设存在 `git_diff` 工具）；不将 implementer 自评作为唯一证据。提供 `schemas/review-result.schema.json`（verdict pass/fail/blocked，specCompliance pass/fail/unknown，codeQuality pass/fail/unknown，findings 数组含 severity/path/evidence/description，testsEvidence 字符串/unknown）；通过必须无 blocker、高风险且两项 pass，有实际证据，不允许空证据伪造。结构化校验只检查数据与一致性，不保证模型判断正确。主 Agent 负责依据 Skill 进行独立 review、修复、复审；Runtime 不强制所有外部 Coding 都经过 Reviewer（未来 Workflow 才能程序化 gate）。用户现有「所有 Coding 任务独立 Reviewer」继续通过实施纪律/用户规则落实。

Brainstorming 在子会话的定位是独立意见与问题列表，而非 headless 里直接审批或连续对话。主 Agent 可以使用相同 Skill 进行交互澄清；Spec/Plan 审批使用已有用户交互，不把审批门禁混入 Runtime。TDD 保留红/绿/重构与验证证据，测试无法执行则 blocked，不允许 mock 成功代替真实测试。Skill 文件复制/改写检查授权与许可证，删除原 Superpowers 全局 bootstrap 前先验证自己的主 Session 仍可用必要技能。若存在上游 skill 的固定 agent 名称、绝对路径、脚本，替换为通用资源引用或移除未提供能力，不做运行时依赖。

## 10. Model-facing Tool、用户命令与迁移

唯一 `subagent` tool 固定小 schema：`action:list|run|parallel|status|wait|cancel|steer|follow_up|resume`。list 返回最多 32 个角色摘要（更多用用户命令）；run `{agent,task,mode?}`；parallel `{tasks:[{agent,task}],mode?}` 仅只读批；status/wait/cancel/steer 指定 runId+attemptId；steer/follow_up/resume 需要明确 message；follow_up/resume 仅允许用户授权继续、禁止自动重复原任务；用户未要求恢复未知副作用时拒绝。无任意 tool/model/extension/cwd/permission override，严格互斥字段、未知拒绝。host 根据 Pi 真实 toolCallId+父 session/branch 生成稳定 request UUID（P0 核对重放身份；无法证明则只允许明确 API requestId），不用模型生成 key。foreground 等待结果、onUpdate 真实 partial；background 持久化准入后返回 handle，wait 单次 final。`executionMode:'sequential'` 验证宿主，不影响内部有界并行。父 abort 取消本次 foreground 批，不取消已独立准入的 background（若 abort 发生在准入完成前，不得创建任务）；后台 wait abort 仅释放 waiter。model-visible content 精简，details bounded，不追加伪造父事件。status 返回真实 state/cleanup/usage；终态 result 按 §4/8，不能通过通知自动重发任务。

用户 `/subagents list|status|inspect|cancel|steer|resume|follow-up|reattach|history|reload|doctor`。inspect 提供 live tool/transcript、当前尝试、结果、断线/cleanup 状态；cancel/steer 精确目标；resume/follow-up 需要非空新指令及明确确认，保留旧 attempt。doctor 不发模型请求、不自动安装、不修改生产；显示本机版本、有效权限、Gate source、run/identity/lease、unknown 核实步骤。短命令名与 keybinding 实测，不侵占 Ctrl+O/TODO。后台完成只在正确 owner 控制者显示紧凑通知，结果可检索；自动唤醒非默认。

迁移：旧 agent frontmatter `name→id`，description/tools/model/thinking/skills 映射；原 skills 默认 optional，用户确认 required。`async` 映射用户选择 mode（角色级默认若确有需求才加字段）；`systemPromptMode/inheritSkills/extensions/excludeTools/permission/defaultContext/memory/allowedAgents` 等无等价字段逐项报告，绝不静默忽略安全配置；缺少 tools 必须明确白名单。dry-run 输出新 Markdown、差异、阻断项，不改旧文件、不导入旧活跃 run。保留旧历史。生产切换：停止接收旧任务，确认所有旧后台运行及子进程终态，备份实际 settings/agents/lock/入口；退出 Pi；移除旧所有发现入口；安装已验候选 pack，doctor 验证单一 tool owner，逐项验证用户清单。失败时停止候选 foreground/background、核实 cleanup，再恢复旧入口与锁，避免两个 runtime 同时控制或写同 workspace。未确认清理不得自动重启冲突写任务；用户明确决定切换。旧包仅隔离 baseline，生产无依赖。

## 11. 实施任务与可执行门禁

每项任务先写失败测试，独立 Reviewer 审查规格与代码质量；每个 gate 有实际命令、输出、版本、原始脱敏证据、结论。P0 探针是最小垂直 slice，不允许变成全量重构；可独立执行，不需付费模型或生产修改。

### P0 — 基线与技术选型（硬阻断）

| ID | 探针 / 交付 | 通过标准 |
|---|---|---|
| P0-01 | 锁实际 Mac/Pi/Bun/Node/SDK/包/源码 SHA、版本与许可；A/B/C/D 隔离配置；用户实际功能清单 | 版本与实际 loader/exports 对应，明确当前依赖后台/恢复/审批/MCP/工作区/auto-wake 等；记录未支持项 |
| P0-02 | 公开 createAgentSession、settings/resource isolation、认证、fresh/open、bind/dispose、真实工具/compaction、native steer | 本地 deterministic provider + 已装 SDK，父子独立、实际 callable/source 与请求等价，安全恢复不重放，原生 API 签名编译 |
| P0-03 | 同一 executor 最小 foreground/detached，真实 pack 启动、runtime executable、loader/认证与 settings | 两路径同 fixture 原生工具/结果/compaction、真实事件、ready/RSS/abort；不复制凭证、不私有 import |
| P0-04 | detached UDS/lock/claim/identity/process group，父 SIGKILL、runner SIGKILL、launch gap、reconnect | §8 锁和协议选型有可复现最小代码、身份与单写者证明，存活后台可接管，重复 spawn=0，清理可核实 |
| P0-05 | Gate 真实 replacement bash、source、uv/prefix、危险 deny、ordinary cancel/子孙进程、R2/R3 | 双路径危险 spawn=0，普通命令真实执行，取消不虚报、清理可证明；失败 Bash 档位 blocked |
| P0-06 | TUI 实时 tool update/HUD、后台 inspector/stop/steer、前台 Esc、switch/fork/tree/reload；与 TODO/Prompt/Tool UI 组合 | 真实 PTY 有界 UI/焦点/结果/控制可用；锁定 public hook，禁止历史查看冒充实时 |
| P0-07 | 扩展 API bus/facade、actual pack peer、第二个扩展调用、资源及 skills 清单 | 跨扩展 public contract 有实际调用、旧 epoch 拒绝；无第二 SDK；模板许可、required/optional、主 brainstorming 完整 |
| P0-08 | 上游 A/C 核心场景 baseline，候选两后端最小 probe，独立 Reviewer | §12 基线/阈值/场景冻结，选择 ADR（见下）；用户确认性能取舍与非核心缺失，不通过则保留旧方案 |

P0 只允许在隔离 agentDir/临时工作区/本地确定性 provider，记录命令、真实 spawn count、实际 process tree、SDK 编译、事件/结果、PTY/资源。真实账号鉴权只验证不泄漏且需用户授权网络调用；未授权则真实模型验收 pending。危险测试仅无害 canary。源码路径与工具 fixture 固定，不用 mock 证明实际 SDK 行为。

**物理后端 ADR 决策（不得跳过）**：默认优先验证混合（foreground in-process + background detached），另测统一 detached（foreground 仅 wait）。若统一 detached 的功能、安全/取消/认证/pack 全通过且 §12 预算满足或用户明确接受测量开销，则选择统一，删除生产 foreground transport；否则仅在混合两路径皆通过且 foreground 支持场景无未解决阻断时选择混合。后台必需，任何方案缺 detached 不得进 R1。若二者都失败，不开始完整 runtime；保留旧包、只允许 R0 isolated preview 或最小修订重新审查。禁止静默 per-run fallback、Agent Core 重写、完整 CLI RPC 当默认 runner。ADR 固定唯一组合、runtime executable、入口/peer/锁/IPC/claim/恢复及控制 SDK 签名、最大并发和性能证据；任何变更重开门禁。

G0-Core=P0-01/02/03/07 基础；G0-Detached=P0-04/08 + 选型；G0-Write/Bash=P0-05 与 native write/edit/worktree 探针分别通过；G0-UI=P0-06；G0-Resources=P0-07；G0-Control=P0-02/04/06 的 resume/steer/reattach。缺真实 evidence 标 blocked/pending；G0-Core+Resources 解锁 P1；P2 另需 Detached+Control，R0 可单独验证而非 production replacement。Bash/UI 可并行验证但 R1 前必须关闭。输出 docs/compatibility.md、ADR、baseline raw evidence、独立 reviewer verdict。

### P1 — Definitions / Policy（G0-Core + Resources）

| ID | 实施 | 验收 |
|---|---|---|
| P1-01 | package/strict tsconfig/lock/schema/DTO CI | strict compile、schema drift、真实 pack |
| P1-02 | Markdown registry、priority/trust、strict parser | duplicate/unknown/version/alias/symlink/size、untrusted 无执行 |
| P1-03 | model/tools/skills/extensions resolve immutable snapshot | 缺资源拒绝，新增角色不改 TS；零工具、无 ambient/fallback |
| P1-04 | settings/doctor/migration dry-run | 旧权限字段完整报告，配置不自动写 |

G1：全部 parser/property/resource tests、独立审查；canonical schema 冻结，无 catalog server。

### P2 — Shared Executor / Dispatch（G1 + G0-Core/Detached/Control）

| ID | 实施 | 验收 |
|---|---|---|
| P2-01 | admission/identity/claim/store、scheduler、状态 reducer | atomic batch、dedup、capacity/workspace、故障无重复 spawn |
| P2-02 | shared SDK executor、选定 transport、真实 ready/events/results | 单/并行、前后台行为等价、fresh、隔离、compaction |
| P2-03 | result/usage/semantic events、terminal commit | 权威 final，partial/unknown usage、磁盘故障不误报成功 |
| P2-04 | basic wait/cancel API/tool adapter | parent abort、background handle、wait 不取消后台、单终态 |

G2：真实原生只读前后台/并行、持久化准入和清理证据通过；禁止工具越权/双写者，不宣称完整替代。

### P3 — Durable Lifecycle（G2）

| ID | 实施 | 验收 |
|---|---|---|
| P3-01 | controller lease、reconnect snapshot/gap、live/dead/unknown reconciliation | 父重启、launch gap、PID reuse、双控制者、失联不重发 |
| P3-02 | cancel latch/deadline/TERM/KILL/cleanup、foreground quarantine（若采用） | 每阶段取消、真实后代退出、未知锁冲突；不杀无关 PID |
| P3-03 | native resume/follow-up、attempt lineage、control journal/steer | 已完成 side effects 不重放；unknown 拒绝自动恢复；命令 receipt 真实 |
| P3-04 | background delivery/history/pagination/lease rebuild、长期 dedup | terminal 可取回，branch 不串扰，跨重启容量正确，历史 300+ requests 不拒绝新合法请求 |

G3：§4/8 完整契约、崩溃故障注入、并行重连、资源计数；无未知假成功。若原生恢复仅支持干净边界，明确展示阻断原因并通过真实常用场景，不得用 fresh 伪造。

### P4 — 自有工具链（G2/G3 + 相应 G0）

P4-01 原生 write/edit + 已批准 worktree/lease，真实 bytes 与冲突测试；P4-02 Gate 显式 loader/版本/source/guard、R2/R3/进程清理，必要最小 Gate 仓改动先独立审查 pack；P4-03 pi-ui card/HUD/Inspector 与 live cancel/steer/resume，实际 PTY、宽度/ANSI、断线；P4-04 pi-tool-ui 可选纯 renderer、TODO/Prompt/Hashline/Compressor（实际安装组合）、混合 pi-ui 版本；P4-05 公共 API 全控制方法和真实第二扩展、scope/epoch。G4-Write/Bash/UI/API 分别记录：危险 spawn=0、无裸 Bash、原 UI/执行不退化、无跨 Session TODO 写、可实时管理后台。失败不以 R0 替代 R1。

### P5 — 工程 Skills 与 Agent Templates（G1，验收需 G3/G4）

P5-01 现有 Superpowers 资源许可/依赖/移除 bootstrap；P5-02 六模板和 review schema；P5-03 主 Agent brainstorming、plan、developer TDD、独立 fresh reviewer、修复复审实际任务。确定性 provider 证明运行契约，不证明模型质量；真实模型配对须授权。G5：无需上游 runtime/全局引导，用户常用工程场景实际通过，未执行 reviewer 不算 pass。

### P6 — 可靠性、性能、迁移（所有适用 G0–G5）

P6-01 §12 全矩阵及独立安全 Reviewer；P6-02 双上游配对、长任务、泄漏、性能/usage；P6-03 typecheck/test/lint/import boundaries/pack clean install，真实入口、peer、resources，不依赖上游/第二 SDK；P6-04 用户隔离试用、迁移/回滚（未确认 cleanup 不切换）；P6-05 README/CHANGELOG/schema/compatibility/status/evidence/最终独立 Reviewer。G6：全部 R1 核心与实际用户清单通过，零容忍无缺陷，性能取舍有批准，用户明确签收才移除旧包。

DAG：P0 -> G0 -> P1 -> P2 -> P3 -> P4 -> P6；P5 资源整理可与 P2/P3 并行，完整验收需 P4；P4 UI 纯组件可在 G2/DTO 冻结后并行，但最终 live/恢复验收需 G3。每任务独立 Reviewer，主 Session 合并、验收，不授权子任务发布。

## 12. 强制测试与双上游验收

### 12.1 强制回归

所有 fixture 独立临时目录、固定 deterministic provider、无真实危险副作用；真实 SDK 测试不能以 mock 代替关键边界。对 provider 请求只保存脱敏后的 schema、工具名与计数，不保存认证信息。

| ID | 场景 | 必须证明 |
|---|---|---|
| F01 | 配置 parser/资源优先级、未知字段、重复 key、恶意 YAML、路径 symlink、非信任项目 | 无副作用，精确错误；Markdown 与 canonical JSON schema roundtrip |
| F02 | 工具集为空、只读、写、缺失工具、通配符、同名覆盖、MCP/间接工具 | 实际 callable/declarations 等价于允许集合；canary 不被修改 |
| F03 | 未授权扩展、初始化错误、迟到注册、动态启用、provider hook | 不发生未授权 extension 初始化或 tool execute；模型未开始时即失败 |
| F04 | required/optional skills、无 read、缺失文件、上下文隔离、project trust | child 只获选择的能力，父 prompt 无新 skill 注入，required 已预加载 |
| F05 | 两个 child 并行、不同模型、设置、cwd、Session、toolCallId 重名 | 无串话、无共享可变状态、无父 settings 改写 |
| F06 | 队列满、batch 原子准入、重复 request、correlation 冲突、capacity=1 | 不重复创建 Session；任何 rejected batch 零实际启动 |
| F07 | queued/starting/running cancel、abort before bind、late event、timeout、provider error | exactly-one terminal；确认清理后才释放 lease（unknown 保留冲突锁）；不自动重试 |
| F08 | native write/edit，worktree 同 root 冲突、独立 root | 实际文件字节和错误等价；冲突调度正确；无自动 merge |
| F09 | Gate 缺席、源冲突、危险 Bash、未知语法、uv guard、prefix | 危险命令实际 spawn=0；裸 Bash fallback=0；普通允许命令执行一次 |
| F10 | Bash cancel before/after admission、长命令、子进程、竞态注入 | 明确可能副作用；清理可确认；不得把竞态报告为未执行 |
| F11 | 扩展/tool/prompt 抛错、storage ENOSPC/permission denied、损坏 manifest | 不误报 succeeded；保留原状态及证据，禁止重放 |
| F12 | 结构化输出合法/非法/超限/多段/空结果、review fail/blocked | 真实终态，review verdict 与 run status 分离，schema 不通过明确失败 |
| F13 | retry、compaction、cache usage 缺失、重复 message_end | 不重复计量；未知不补零，估算与账单分离 |
| F14 | 主 Session switch/fork/tree/reload/shutdown、旧 waiter/late callback | controller epoch 与 durable owner 分离；新分支无旧结果、无旧 HUD、无跨 Session 批准 |
| F15 | TUI 40/80/120/240 列、极窄 0/1/2/10、Unicode、主题、ANSI/OSC52、resize | 所有输出宽度合法；不触发终端命令；关键状态可读 |
| F16 | 1000 partial、final 更正、迟到 partial、缺失 final、compressor 改写 | snapshot 替换；最终宿主结果权威；不伪造行号/退出码 |
| F17 | TODO HUD、Prompt、Gate、Tool UI、Hashline（实际安装组合） | 无重复注册、无父历史污染、原 UI/执行/审批等价 |
| F18 | print/RPC/json、UI off、渲染异常 | 不挂载 UI、不改执行结果；危险操作仍 deny |
| F19 | pack、干净安装、旧包冲突、peer 解析、schema/skills 文件齐全 | 独立启动；不依赖旧包；无第二套 Pi runtime |
| F20 | 历史重开、多个父进程、损坏/未知 version、owner 活跃 | 不误标其他进程；可安全 reattach，不自动重新 prompt；不删除活跃数据 |
| F21 | 第二个真实扩展调用 API、重复 listener、异常 subscriber、wait abort | 无全局 ctx、无泄漏、正确 identity/epoch、结果可靠 |
| F22 | 上游 A/B 用户常用场景、迁移及回滚 | 实际使用需求满足；核心后台/恢复必须通过；实际依赖的 MCP 等未覆盖不迁移 |

| F23 | 父 SIGKILL/exit/reload，后台活跃与排队 | live 继续，未启动队列按契约 interrupted；foreground 随 caller 取消 |
| F24 | launch intent/claim/ready 各点崩溃、重复 launch | 实际 prompt 与写副作用不重复；unknown 不重派发 |
| F25 | runner SIGKILL、PID reuse、错误 endpoint/nonce/version | 不误杀、不误接管；终态/cleanup 真实 |
| F26 | 两父进程同 owner、不同 owner 同 agentDir | single controller、全局容量/lease、旧 lease 控制拒绝 |
| F27 | IPC split/coalesce/oversize/malformed、慢客户端、断线 gap | bounded buffer、snapshot sync、terminal 可查，不重复执行 |
| F28 | 已成功 follow-up、失败/取消 resume、未配对 tool、权限变化 | 原生历史真实继续，新 attempt、旧结果不变；不安全拒绝 |
| F29 | steer 重复 ID、冲突、SDK 入队前后 crash、迟到控制 | receipt 真实，unknown 不自动重发；旧 attempt 不控制新 |
| F30 | terminal result/manifest commit 间 crash、ENOSPC、索引损坏 | 原生历史保留、可对账，不误报成功、不重复准入 |
| F31 | 300+ request、历史分页、超限 control、重复终态通知 | 不丢幂等记录、不因历史满拒绝正常新 run；cancel/terminal 保留 |
| F32 | 后台 worktree 与父同时工作、未知副作用与重启 | 不自动合并/清理；冲突锁跨重启保留 |
| F33 | 多小时运行、provider retry/compaction、断线恢复 | 不因全程默认 timeout 结束，真实 usage/状态/控制可用 |
| F34 | 双后端行为 A/B（混合时）、统一 detached 等价（选定时） | 原生工具、配置、策略、消息、结果语义一致 |

### 12.2 比较协议（非实测目标）

A=当前 Pi + nicobailon/pi-subagents + 实际 UI 生态；B=候选同 Pi/生态；C=OMP 独立宿主；D=原生 Pi + 同生态但无 subagent 用于空闲差值。冻结各确切版本、硬件、模型/认证、任务、权限、资源、工作区和测试脚本；OMP 无法相同 SDK，单独注明 host/provider 差异。正常核心场景各≥30 次，关键故障各≥20 次（detached launch/kill/reconnect、取消、恢复等），100 次串行、2/4 并发、至少一次多小时有真实活动的长运行；离线 deterministic provider 可模拟长流式/compaction，另做真实日常任务配对（付费须授权）。场景分别统计成功/失败、timeout、error category、actual spawn count、重复副作用、cleanup、ready、RSS/heap、request/usage。随机交替、同样本与配置；不可把不共有能力混进平均值。原始记录、失败样本保留。候选任一可重复新增可靠性失败即阻断，修复后重测全部相关场景；上游已有缺陷不成为候选放行理由。样本不证明统计意义上普遍等价；必须由实际使用者签收。

| 指标 | 初始目标（P0 采样后冻结，调整须用户批准） |
|---|---|
| B 对 D 空闲新增冷启动 median / RSS median | ≤50ms / ≤15MiB |
| ready（不含 provider 网络） | P95 ≤2s，median ≤A 同场景 1.25 倍；分别记录各物理路径 |
| child RSS | 报告父+1/2/4 child 的总量与单进程值；无预设极端阈值，按 A/C 同场景与实际内存预算冻结 |
| compact card / 100 行 inspector render P95 | ≤2ms / ≤15ms |
| UI active redraw | 合并≤10Hz，terminal 立即；空闲无轮询/额外 daemon |
| 纯 UI 模型调用/token | 0/0；主 Agent 非委托 schema 额外目标≤500 tokens/request，实际 tokenizer 样本 |
| 长任务 | 默认无全程强制截止；显式 deadline、SDK provider timeout、stalled 诊断可用 |
| cleanup | 已确认终态的 listener/timer/socket/lease 回到基线，受支持后代退出；合法 transcript 增长单列 |

冷启动≥20 次，ready≥30，render≥100；原始绝对值与 median/P95/差值；实际 Mac arm64 为主。性能可合理牺牲换故障隔离，但必须实测、用户批准；禁止使用裸 Agent Core RSS 代替等价 Session、调整数字冒充通过。禁止自动付费 benchmark；OAuth 实际账单未知不报零。

### 12.3 零容忍与实际替代签收

未授权执行、重复派发造成重复写、跨 Session/Agent/审批串扰、错误成功、声称 cleanup 后仍残留受支持进程、承诺持久化结果丢失、Resume 静默重放副作用、未知 usage/费用伪零，任一即阻断。不能靠总体通过率掩盖。基线 A 与 C 共同核心场景逐项比较；不共用场景列明，不降低用户实际使用要求。试用至少覆盖日常 scout/developer/TDD/reviewer、并行、后台同时主任务、stop/steer、崩溃恢复、真实 UI；同一写任务不同时在生产执行。未获得真实模型/试用证据只可宣称技术测试，不能签收完整替代。最终独立 Reviewer 按 B01–B08、M01–M09 与 F01–F34 逐项核对。

## 13. 风险登记、审计闭环与 DoD

| 风险 | 决策/处置 | 阻断条件 |
|---|---|---|
| SDK/Bun/独立 runner 加载/认证 | P0 pack/真实 SDK/版本 ADR | 两种组合不能通过，不重写 Agent Core |
| 启动与身份/锁 | §8 admission/claim/UDS/OS identity | 重复 prompt/不安全接管/未知无可操作核实路径 |
| Gate R2/R3 与 shell 后代 | §6 实际 source/guard、真实 cancel 证据 | 危险 spawn>0、清理未证；父 Gate 风险单独追踪 |
| 工具隔离 | §5/6 active/callable/source/实际 side effects | 未授权工具或 extension 执行 |
| 原生 Resume/Steer 不等价 | §4.5 真实 reopen/receipt、安全边界 | 关键实际恢复/控制场景失败 |
| 跨重启写冲突 | §4/8 global leases/worktree | unknown 被当作释放、后台写共享父 cwd |
| UI/Tool UI public API 缺失 | §7 纯组件 fallback/PTY | 无实时后台控制/父 UI 退化 |
| storage/usage/通知 | §8 durable commit/unknown | 假终态、结果丢失、费用伪零 |
| 上游核心功能缺失 | P0 清单、P6 配对/签收 | 不可替代，不卸载旧包 |

### 13.1 审计追踪（设计处置，不代表测试关闭）

| ID | v1.1 处置 | 关闭证据 |
|---|---|---|
| B01 | §0/4/10 后台、resume、follow-up、steer | G3/G6, F23/F28/F29 |
| B02 | §5/11 共享 executor，P0 后端 ADR | G0-Detached/F34 |
| B03 | §4/7/8 owner 与 controller 分离 | G3, F14/F26 |
| B04 | §8 durable admission/claim/result/journal | G3, F24/F30 |
| B05 | §4/6/8 cancel/identity/后代退出 | G3/G4, F07/F10/F25 |
| B06 | §6 Gate deny/R2/R3 与真实边界 | G0-Bash/G4-Bash, F09/F10 |
| B07 | §12 A/B/C/D 配对与用户验收 | G6, F22/F33 |
| B08 | §7/10 realtime 控制及结果交付 | G4-UI, F15/F27 |
| M01 | §3 唯一 Markdown/canonical DTO | G1/F01 |
| M02 | §3/9 required/optional 与主 brainstorming | G5/F04 |
| M03 | §4/8 后台写独立 worktree | G4/F32 |
| M04 | §8 持久化 dedup/分页 | G3/F31 |
| M05 | §4.6/8.3 API/IPC 分离、remote wait | G4-API/F21/F27 |
| M06 | §8.4 usage 真实归因 | G2/F13 |
| M07 | §7 pure UI / TODO ownership | G4/F17 |
| M08 | §5/6 callable/source/indirect | G0-Core/F02/F03 |
| M09 | §4/12 有界并发、无默认短 deadline | G3/F33 |

以上 17 项当前状态均为 **contract addressed / verification pending**。不以文档修订宣布已关闭实机阻断。具体 SDK runner 入口、锁/身份、原生恢复边界、审批与性能必须在 P0 写入冻结 ADR；此为实施门禁而非可绕过的 TODO。若未证不得进入依赖阶段。

### 13.2 Definition of Done

- [ ] G0 ADR 选定生产后端，真实 macOS 安装 SDK/认证/IPC/锁/清理/恢复证据齐全；无私有 SDK、无自研 Agent Core。
- [ ] R1 全核心与实际使用清单逐项通过，后台/reattach/resume/follow-up/steer 不缺失；非核心缺失经用户明确接受。
- [ ] 精确 Agent/Tools/Skills/Extensions/Model 配置、原生 compaction、结构化结果、Usage、公开 API 均真实验收。
- [ ] durable 单写者/幂等/控制租约/工作区 lease/退出与未知副作用处理通过，零容忍缺陷为零。
- [ ] Gate source、危险拒绝、普通 Bash 取消/后代清理，R2/R3 的实际支持边界有审查；不绕过父策略。
- [ ] 实时后台控制 UI、前台更新/Esc、pi-ui/tool-ui/TODO/Prompt 组合回归；无假事件/跨 Session 更新。
- [ ] F01–F34、双上游对照、长任务、资源/性能、实际日常试用、独立 Reviewer 与用户签收均有证据。
- [ ] 实际 pack 干净安装、迁移/回滚，旧包无生产依赖，许可证/文档齐全；未关闭阻断或档位相关高风险为零。

`docs/implementation-status.md`: taskId | pending/running/blocked/passed | owner | baseline commit | implementation commit | evidence | actual test results | reviewer identity/verdict | limitation | next action。所有阶段 evidence 不得先写 pass；SDK/权限/接口/版本变更重开对应 gate。原 Gate 父审批缺陷单独追踪，不以子代理成功掩盖。

## 14. 未来扩展边界

Workflow 未来只依赖 canonical schema 与公开 Runtime API/Run events/correlation，自己拥有流程、审批、质量门禁、重试和恢复策略。Studio 编辑 Markdown/canonical DTO，配置只影响后续运行；不建设 graph schema 或 UI 服务。Fork context/MCP/nested/auto-wake 等仅按实际迁移需要提升，其余独立立项；无自动恢复、Mission/Goal。不得为未来创建未使用的通用抽象。

## 15. 实施 Agent 启动指令

本文件是 v1.1 唯一实施基线；v1.0 与审计仅用于追溯，不并行执行相冲突的旧规范。先执行 P0，不修改生产、不自动付费、不卸载旧上游。锁版本并完成真实最小 SDK/Detached/Resume/Steer/IPC/身份/Gate/PTY 探针和 A/C/D 基线；输出可复现命令与原始脱敏证据、选型 ADR、独立 Reviewer。G0 未通过不得开发依赖其假设的完整 runtime；失败保留上游，不降级核心、不静默 fallback、不重写工具。按 P1–P6 TDD + 独立 reviewer 实施，每阶段合并后回归。配套仓仅最小公共接口改动，独立 pack/review 后锁定；用户决定真实付费测试和生产替换。候选无法达到共同核心可靠性就不宣布重构成功。
