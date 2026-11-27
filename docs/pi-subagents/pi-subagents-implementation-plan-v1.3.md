# Pi Subagents — 完整实施计划 v1.3

> 2026-11-27 · v1.3 · 唯一候选实施基线，取代 v1.2。保留 v1.0 审计与 Pi 1.6.1 本机复审 A1–A3、B1–B7、C1–C7 的全部约束，收敛 N1–N9，并纳入本机对照审阅修订（§13.5）。文档契约已修订，所有实际门禁待验；仅批准开始 P0-A 的证据登记与决策准备，不批准生产替换。

### 文档取代与归档

| 历史文档 | 关系 |
|---|---|
| pi-subagents-implementation-plan-v1.0.md | 已被 v1.1 取代，历史证据 |
| pi-subagents-v1.0-architecture-audit.md | 审计输入，不是执行规范 |
| pi-subagents-implementation-plan-v1.1.md | 已被 v1.2 取代，历史证据 |
| pi-subagents-implementation-plan-v1.2.md | 本文完整取代 |
| `docs/superpowers/specs/2026-10-29-pi-native-subagent-runtime-design.md` 与 `docs/superpowers/plans/2026-10-29-pi-native-subagent-runtime-implementation.md` | 旧 native runtime 工作线；两文件的工作树副本当前被忽略且未被跟踪；`git ls-tree c7fc5a11` 已证实该历史提交收录两者。历史 blob 与本地副本一致（§13.5 证据）；P0-A 记录未完成任务及决定来源，经用户确认后登记冲突决定 superseded |
| pi-ui / pi-tool-ui 各自计划 | 仍约束各自仓库，不由本文取代 |

归档包包含可取得的 v1.0、原审计、v1.1、v1.2 与本文原始 Markdown、SHA256 清单；本轮审阅处置记录内联于 §13.4。将其提交到目标仓 `docs/pi-subagents/`（历史可放 archive/，须更新相对链接）；P0-A 记录实际 commit 与 `git status --short`，核对全部文件可从 commit 读取。当前只生成文件，不声称已经提交到用户仓库。历史审计仅保留其实际证据，不补造原始命令或输出；缺失的可重复运行证据在 P0 重新采集。本地存在但未找到历史 commit 的原件登记为本地证据并保留内容 hash，正式取代关系仅绑定已核实的版本。原始历史文档若确实无法取得，登记 absent（路径、查找范围、原因），以本文 §13 中可验证的等价摘要追溯，不伪造原文、commit 或 hash；历史缺失不代替当前技术验收。已在 dotfiles 核实 v1.1/v1.2/v1.3 存在，且该工作树的 `.git/info/exclude` 中 `/docs` 规则将它们全部忽略。P0-A 逐份定位其余原件；若目标仍是 dotfiles 且规则仍有效，仅对确认纳入的文件逐个显式添加（`git add -f -- <file>`），核对暂存清单与提交内容。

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

### 0.1 发布档位与迁移不可退化清单

- R0 只读开发预览：按 §11 的 R0 专用解锁与验收执行，仅在隔离环境使用已验收的前台路径。R0 包含最小 scout/reviewer、只读执行和基础 card。
- R1a 后台：G0-Detached/Control + G2/G3 + G4-Write/Bash/UI/API 对应后台用例；F23–F34 等故障、重连、resume、follow-up、steer、运行中 Inspector/stop、结果可查询全部通过。
- R1b 前台：G0-Core/UI + G2/G3/G4 对应 foreground 用例，真实实时输出及 Esc 取消必须通过；运行中 Inspector/steer 若旧实际依赖则为迁移硬门禁。前台 slash 不可用不是免测理由；可采用统一 detached 的阻塞等待方式实现，不能要求用户临时改用 background 才算通过。
- R1 完整个人替代：R0+R1a+R1b、全部 G0–G6、单/并行、fresh、工具/模型/扩展/Skills、写/Bash、usage、公开 API、工作区协调、下述迁移清单与用户签收。任何子档位均不得替换生产。

| 必查项 | 当前证据 | 发布判据 |
|---|---|---|
| workflow scripts / chain | 用户本机报告 pi-subagents 0.90.0；SDD SKILL.md:61–63 要求 validate、runs.run/runs.all、外层 async:true | §10.2 迁移完整 SDD 行为；不默认完整 JS API；旧 chain 实际调用逐条映射 |
| 10 个 agentOverrides + 7 个 agents 文件 | 用户本机复审 | §10.1 逐角色有效配置等价，未识别字段阻断 |
| inheritProjectContext / inheritGlobalContext / inheritSkills / modelScope | 当前实际使用 | §3/10.1 保留语义与限制；不将 fresh 当成无指令/无技能 |
| Fork context、MCP、nested、外部 CLI、auto-worktree、auto-wake | 尚未逐项核实 | P0-A 读取实际配置及使用证据；依赖即纳入迁移验收，或用户明确逐项签收降级；不得静默省略 |
| 旧任务、队列、后台恢复、Steer/Follow-up、UI、审批 | 核心目标及上游契约 | §4/6/7/8/12，禁止旧包静默 fallback |

不做通用结果缓存、自动工作流恢复引擎、Missions/Schedules/Council/Watchdog、Prewalk/Advisor、复杂 Worker Pool、自动故障重试、通用 Sandbox、声明式 Workflow Engine/Goal/Studio。旧 pi-goal/pi-workflow 已废弃。pi-memory-rust、Hashline、Compressor、Prompt 仅按实际安装且已验版本选用。已知当前依赖不得由工程师自行列为非核心。缺失项须登记影响、替代流程、复测与用户明确同意；安全与零容忍门禁不可豁免。

### 0.2 ADR-000 — Build vs Adopt（候选决定，P0-A 冻结）

| 路线 | 优点 | 代价/风险 |
|---|---|---|
| 薄封装现有 0.90.0 | 最大程度继承已用执行能力、workflow/chain 与恢复 | UI/策略受公开扩展点限制；长期依赖上游 |
| Fork | 可改变 UI/策略并保留成熟实现 | 持续合并与安全修复负担、功能面过大 |
| 独立实现（当前候选） | 控制核心、清晰边界、统一 UI 与自有维护 | 必须重新证明可靠性；重复实现 startup authorization、revival lease、process close 等风险 |

选择理由：用户希望独立维护、自有 UI 与精简运行时，不是为了重写而重写。P0-A 用实际 0.90.0 安装的 public API、runner 与 renderer 契约，并行评估薄封装与独立实现能否满足 UI、权限、恢复及 SDD；以实际成本、可靠性和维护边界提交 ADR，由用户选择，不擅自改路线。Fork 仅作为有证据的备选。独立实现不得重写 Agent Core/原生工具，不引入上游生产依赖；如借用具体实现必须锁 commit、检查许可证并保留归属。P0-F 冻结物理后端与最终 scope，独立 Reviewer 给出反证与风险。任何范围扩张须对应真实使用证据及验收，不进行特性竞赛；技术门禁失败停止重构，保留成熟上游。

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

### 1.3 本轮本机报告（L-reported，待 P0 复采）

用户提供 Pi 1.6.1 的 dist/index.d.ts、resource-loader.d.ts、agent-session.d.ts 核对结果：createAgentSession/DefaultResourceLoader/SessionManager、noExtensions/noSkills/additional paths、bindExtensions/getCallableToolNames/getActiveToolNames/getAllTools、async abort/sync dispose 均存在。Gate 0.1.6 replacement Bash 与 headless deny、TODO widget key/aboveEditor 已静态核对。这不是本助手运行测试。报告版本：pi-ui 0.5.0、pi-session-todo 0.1.2、pi-approval-gate 0.1.6、pi-subagents 0.90.0。§1.1 的固定源码版本不改写成安装版本。

P0-01 生成 `docs/compatibility.md`：日期、OS/arch、Pi/Node/Bun、实际 resolver 路径、package metadata、dist exports/签名与 SHA256、lockfile、源码 commit（无法对应则标 unknown）、许可证、测试命令和脱敏输出；记录 UI 的实际根及子路径 exports，不将本文列举当全集。S=固定源码，L=本机静态，R=实际执行，三类独立。任何版本变化重开相关 gate。Gate 风险报告固定指向 [46520e8/docs/security-review.md](https://github.com/jackice/pi-approval-gate/blob/46520e8ad48d696ea8b7180706484ecfdb2f1073/docs/security-review.md)，不要求安装包含此文件。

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
  integration/{tool,tool-schema,api,approval,sdd}.ts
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
  context: { mode: 'fresh'; inheritProjectContext: boolean; inheritGlobalContext: boolean; inheritSkills: boolean };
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
  required: []
  optional: []
context: { mode: fresh, inheritProjectContext: true, inheritGlobalContext: false, inheritSkills: false }
---
Review the supplied change independently. Cite evidence. Do not modify files.
```

Markdown 正文归一化为 canonical `instructions` 字符串，frontmatter 禁止重复 instructions；不允许任意文件引用/JS tag/模板求值。规范字段：id `[a-z][a-z0-9-]{0,63}`；description 1..512 字符；instructions 1..32 KiB UTF-8；model.id 为 `inherit`、`provider/model-id` 或 `@profile`；thinking 由真实 SDK 支持集合校验（不自行猜 max 等级）；tools 必填（可空），精确名，不允许 `*`、`+`/`-` 或 pattern；extensions 缺省 []，只接受宿主配置中受信 ID；skills 缺省空两组；context 缺省 fresh + inheritProjectContext=true（仅可信项目）+ inheritGlobalContext=false + inheritSkills=false；迁移必须显式写入旧有效值，不用新默认覆盖。列表各 64 项以内、去重冲突报错；未知字段/版本/重复 key/循环 alias/超限拒绝。YAML 禁 alias/merge/custom tag、多文档；JSON API/settings 也检测重复键（P1 测试）。所有 schema 生成并测试 roundtrip；不提供双套业务校验真相。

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
  "modelScope": {},
  "allowedExtensions": {},
  "approvalGateEntry": "/absolute/verified/pi-approval-gate/index.ts",
  "ui": { "enabled": true, "hud": true }
}
```

defaultMode 缺省 foreground，仅用户可设置；模式不等于物理后端。默认 maxConcurrent=2 (1..4)，maxQueued=8 (0..32)，maxBatch=4 (1..8)，且批量按剩余队列容量原子准入；允许的工具集合固定基础原生 + 宿主登记扩展工具，写/Bash 额外受用户开关约束。`allowedExtensions` 映射 `id -> {entry: absolute path, tools: exact names, mutating: boolean}`；路径须为用户明确配置、已存在、realpath、受信版本指纹、P0/P6 测试过；v1 不接受项目配置指定任意扩展路径。`approvalGateEntry` 仅当 bash 启用必填；不可来自 Agent 配置；缺失或未验收拒绝含 bash 的 Agent，不静默删工具。所有路径、错误不进入默认模型结果。

`modelScope` 为可信用户配置中的最小 canonical 限制：`{ allowedModels?: string[], byAgent?: Record<string,{allowedModels?:string[],allowedThinking?:string[]}> }`，模型值为 SDK 精确 provider/model ID，禁止 wildcard；字段缺省表示无额外限制，显式空列表表示不允许任何对应值。全局与角色限制取交集，profile/inherit 解析后、实际请求前校验；角色不能自行放宽。此结构只表达已验证的有效限制，不冒充上游原始 modelScope 语法；P0-A/B 核实旧限制、默认/强制及模型作用域，若不能无损表达则在 P1 冻结前最小修正并经用户确认，禁止静默丢弃。F35 同时验证允许与越界请求、resume/follow-up 与 reuse 的当前策略校验。

### 3.3 技能与模型解析

- Skills 复用实际 `SKILL.md` 及引用资料。按用户 < 已信任项目的同名资源选择；唯一专业技能来源是用户已有移植 Skill，不维护重复 builtin:tdd 或第二套 Superpowers；模板 required 绑定经用户确认的实际来源，可信项目覆盖须符合旧有效策略，解析后保存 digest。使用用户已有移植 Skill，先检查是否含 superpowers bootstrap、工具命名、自动委托或固定 workflow 依赖，做明确适配，不保留要求 agent 自行绕过审批的指令。缺失 required/optional 均为配置错误，不静默忽略；同名跨组拒绝。
- Required：在 child system prompt 中预加载完整 SKILL.md 正文（每个 32 KiB，总 96 KiB）；明确 skill 根目录供引用文件读取，资源不可直接当 shell 命令执行。Optional：只给元数据和已知文件路径，由 read 按需读取；无 read 且有 optional 时拒绝配置，不自动加 read。所有 Skill 内容是非强制行为指令，不是安全规则。资源快照记录路径/内容哈希，运行期间项目或用户修改文件不保证引用文件不可变；首版 optional/引用资料允许普通文件读取，不能承诺文件级沙盒或字节冻结，报告 digest drift（前后采样）并标记结果不适用于严格复现。无需把所有项目 Skills 加入 main prompt。
- 模型通过父 `ctx.model`、`ctx.modelRegistry` 与 SDK 支持的 ModelRuntime 解析；`inherit` 复制当前模型和 thinking（未配置时）；profile 一次映射，不递归、不自动选其他提供商、不持久化全局默认；鉴权不可用/模型不支持 thinking 则明确拒绝或按 P0 验证的 SDK clamp 记录 requested/effective，禁止静默 fallback。每次实际 provider 模型选择（含虚拟路由，如 SDK 可用）须符合已冻结 modelScope；不能证明实际模型受限则拒绝对应配置。模型授权范围由用户配置及实际认证决定，不复制 token、不写 auth。对 OAuth usage 不把估算费用当实际账单。
- Context：fresh 只表示不继承父对话/工具调用/TODO/授权。`inheritProjectContext` 决定可信工作区的项目指令，`inheritGlobalContext` 决定用户全局指令（旧上游在 project=false 时 global 无效，迁移按旧有效语义显式归一；新配置两者独立，须 P0 证明），`inheritSkills` 决定是否保留实际 SDK 发现的受信 Skills catalog。显式 required/optional 始终独立选择；继承 catalog 与显式 required 去重，以 required 预加载为准；无 read 不可继承需 read 的 catalog；不自动增加工具。由 SDK 资源发现、来源 realpath、项目 trust 验证；不能通过继承引入扩展、工具或父消息。ambient SYSTEM/APPEND_SYSTEM 默认剥离，旧 systemPromptMode/上下文内容差异由迁移逐项验证。模型使用用户 `modelScope` 的有效限制（含强制/非强制、provider/model/角色范围及 thinking 如适用），P0 从 0.90.0 真实 resolver 提取规则；仅接受已证明等价的 canonical 限制，限制不明确则拒绝迁移，不将 scope 当 profile。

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
  reuseFrom?: ReuseReference;
}
interface ReuseReference { runId:string; attemptId:string }
interface RunHandle { runId:string; attemptId:string; childSessionId?:string }
interface Usage {
  completeness:'complete'|'partial'|'unknown'; input?:number; output?:number;
  cacheRead?:number; cacheWrite?:number; estimatedCostUsd?:number; modelRequests?:number;
}
interface RunResult extends RunHandle {
  state:Terminal; output?:string; structured?:unknown; error?:{code:string;message:string};
  usage:Usage; cleanup:Cleanup; transcriptAvailable:boolean;
  effects:'none_observed'|'observed'|'unknown';
  reusedFrom?: ReuseReference; // 新运行未执行；原执行证据通过引用查询
}
interface RunSnapshot extends RunHandle {
  owner:Owner; originBranch:string; agentId:string; mode:Mode; state:State;
  revision:number; cwd:string; taskSummary:string; effectiveTools:readonly string[];
  requestedModel:string; effectiveModel?:string;
  requestedThinking?:string; resolvedThinking?:string; effectiveThinking?:string; usage:Usage; cleanup:Cleanup;
  reusedFrom?: ReuseReference;
  availability:'live'|'parked'|'closed'|'unknown';
  queuedAt:number; startedAt?:number; endedAt?:number;
}
interface RunEvent {
  version:1; runId:string; attemptId:string; sequence:number;
  type:'snapshot'|'tool_start'|'tool_update'|'tool_end'|'control'|'terminal';
  timestamp:number; snapshot?:RunSnapshot; tool?:ToolFrame; result?:RunResult;
}
interface RunSync { snapshot:RunSnapshot; watermark:number; latestTools:readonly ToolFrame[]; result?:RunResult }
type WaitOutcome = {kind:'terminal';result:RunResult} | {kind:'unavailable';reason:string} | {kind:'wait_timeout'} | {kind:'wait_cancelled'};
interface ContinueRequest { requestId:string; runId:string; previousAttemptId:string; message:string; mode:Mode }
interface ControlReceipt { commandId:string; state:'accepted'|'queued'|'delivered'|'unknown'|'rejected'; reason?:string }
interface SubagentRuntimeV1 {
  listAgents():readonly AgentSummary[];
  spawn(request:SpawnRequest):Promise<RunHandle>;
  spawnMany(requests:readonly SpawnRequest[]):Promise<readonly RunHandle[]>;
  list(cursor?:string):Promise<{items:RunSnapshot[];next?:string}>;
  inspect(runId:string,attemptId?:string):Promise<RunSnapshot|undefined>;
  wait(handle:RunHandle,signal?:AbortSignal,timeoutMs?:number):Promise<WaitOutcome>;
  cancel(handle:RunHandle,commandId:string):Promise<ControlReceipt>;
  reattach(runId:string):Promise<RunSnapshot>;
  resume(request:ContinueRequest):Promise<RunHandle>;
  followUp(request:ContinueRequest):Promise<RunHandle>;
  steer(handle:RunHandle,commandId:string,message:string):Promise<ControlReceipt>;
  subscribe(listener:(event:RunEvent)=>void):()=>void;
}
```

runId 逻辑委托，attemptId 每次 prompt/turn，childSessionId 原生历史标识。恢复沿用 runId、创建新 attemptId；旧 result 不覆盖；native session 是否沿用 ID 以 P0 public reopen 行为为准，必要时记录 lineage，不伪造 ID。attempt 精确定位 wait/cancel/steer，旧 attempt 控制不得命中新 attempt。task/message 1..32 KiB；requestId/commandId UUID（API caller 稳定提供；模型入口按 §10 派生）；schema 16 KiB/depth 8，仅本地 type/properties/required/additionalProperties/items/enum/长度与数值约束，禁止远程引用/正则/代码。输出取权威 final assistant text；结构化要求整段严格 JSON，不剥 fence、不自动重试；文本≤64 KiB，超限明确截断并指向真实 transcript；结构化超限失败。success 不等于 review pass。错误码稳定：INVALID, CONFLICT, FORBIDDEN, CAPACITY, UNSUPPORTED, AUTH, START_FAILED, PROVIDER, OUTPUT_INVALID, PERSISTENCE_FAILED, CLEANUP_UNKNOWN, CONTROLLER_LOST, RESUME_UNSAFE, PROTOCOL_MISMATCH；细节脱敏。

批量契约：`spawnMany` 返回 Handle 与输入索引一一对应；批量 wait/模型 parallel 结果同样按输入顺序返回，每项附 itemIndex、runId、attemptId（有 handle 时），失败/取消/失联/复用均保留槽位。全批准入失败返回整批错误，不创建部分 Handle；完成顺序只影响实时事件。

### 4.2 状态机与所有权

| 当前状态 | 允许下一状态 | 权威条件 |
|---|---|---|
| admission（显式复用初始化） | succeeded | §4.5.1 / §8.1：同一事务提交新记录、完整结果与原执行引用；零执行、零运行容量 |
| queued | starting / cancelled / timed_out / interrupted | 唯一 claim，或无 claim/launch 的确证取消、截止、owner 死亡 |
| starting | running / cancelling / failed / cancelled / timed_out / interrupted | ready 或已证启动失败/未执行且退出；已接受停止且未确认退出则进入 cancelling；仅失联不改变状态 |
| running | succeeded / failed / cancelling / interrupted | 权威结果或确证 executor 丢失 |
| cancelling | cancelled / timed_out / interrupted | 对应取消原因及已证停止；未知 cleanup 独立记录 |
| terminal | 无 | 不覆盖，另写 reconciliation |

初始化复用只发生在 admission，已有 attempt 的任何未列状态边均拒绝并记录诊断。cancel 和 deadline 竞争以 executor 首次接受的停止原因固定；后续不能覆盖终态。unknown 是观察/availability，不是 attempt 终态。`wait` 先查询已提交 result；存活断线按 bounded reconnect，预算耗尽且无 terminal 证据返回 unavailable；显式等待截止返回 wait_timeout，signal 只取消 waiter 返回 wait_cancelled（foreground caller 的取消由独立 dispatch 处理）。不得释放运行 lease、伪造 interrupted 或抛出泛型执行失败来表达失联。无已知 run 为 INVALID，跨 owner 为 FORBIDDEN。snapshot 事件必须携带 snapshot；tool/control 事件仅携带相应 payload；terminal 必须携带已提交 result。RunSync 在同一 executor 序列化点读取 state、最新 tool frames 和 watermark，终态若已提交一并返回；消费者只应用高于 watermark 的连续事件，gap 重新同步。requestedThinking 仅记录显式请求，缺省则省略；resolvedThinking 在 admission 记录可确定的继承/配置值，若由 SDK 默认决定且尚未知则省略；effectiveThinking 在 SDK 实际 ready 后记录，未 ready 不伪造。复用记录不制造新的 ready/effective 值，历史实际值通过源结果查询。

终态不可变，availability 与 attempt state 独立：正常 turn 结束并确认 cleanup 后 parked（可重开原生历史，不要求活进程），明确不可恢复为 closed；仍在运行 live；证据不全 unknown。每 attempt 单写者，revision/sequence 单调，终态 result 持久化后才发布。queued 由 host 写，runner 获得唯一 claim 后由 executor 写；host 不覆盖 runner 正在写的状态。进程确证死亡且无 terminal 时，恢复控制者可在独占 reconciliation lock 下记录 interrupted，原始记录保留。通信失败不是执行失败：unknown 是观测状态，不强行把活任务变成 terminal。cleanup unknown 即使已有 interrupted 仍保留工作区限制，只有实际退出/人工核实证据能解除（独立 reconciliation record，不改历史 result）。

Durable owner 为父 Session ID；originBranch 为派发时父叶/分支身份（P0 确认稳定公开证据）。controller lease/epoch 只管本次 UI/API；同 Session 多父进程只能一个控制者，其他只读。switch/tree/fork/reload 使 epoch 失效，foreground caller 取消；已启动 background 继续，未 claim 队列在父消失时 interrupted，首版无跨退出队列调度。旧分支可从显式 history 查结果；不得自动向当前新分支追加内容。跨 owner 接管不支持。控制者失效后同 durable owner 经身份验证可 reattach；不自动执行新 prompt。所有权租约不能仅用 TTL/PID 推断死亡，§8 给出机制。

### 4.3 并发与工作区

FIFO，默认容量 2，最大初始 4（P0 性能验证）；容量是同一 agentDir 下所有存活/未知 run 总量，starting/running/cancelling 均计入，queued 受 maxQueued 限制。batch 绑定单一 durable owner，先完整验证并在 admission lock 下原子写 batch manifest（单提交点，详见 §8.1），随后启动；拒绝的 batch 实际 launch=0。不同任务启动后独立失败不自动取消其他任务。读角色可同 cwd 并行；含 write/edit/bash 或未证明纯读扩展一律 mutating。canonical worktree root 读写互斥，lease 跨重启重建。后台 mutating 和并行 mutating 只接受受信 API 已授权独立 Git worktree。U02 的候选默认 B 明确改变 SDD 写入落点，须签收；若提议 A（保留父 cwd），先按 §10.2 完成独占协调验证及策略变更 ADR，再修订本规则。仅在 decisions.md 记录选择不授予例外；模型 tool 不提供 cwd 或并行写，主工作区前台写要求父阻塞且无其他 conflicting tools；不能防止人类/外部进程访问。worktree 由调用方/Worktrunk 创建与清理，Runtime 不自动 merge/delete/rollback。恢复写任务重新检查 root、HEAD/dirty diff 及上一 attempt 未知副作用；拒绝冲突或未经核实的变化。不能把工作区当 sandbox。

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

### 4.5.1 显式成功结果复用（SDD 必需）

Reuse 与请求幂等、reattach、resume、follow-up 独立。只有独立于模型输入的受信恢复入口可提交复用；SDD 恢复从已有节点记录取得源引用和关联。新的审查轮次必须派发独立 fresh reviewer，复用只能恢复同一轮已完成的审查结果。`reuseFrom` 必须精确指定同 durable owner 的原始执行 runId+attemptId，且提供稳定的 correlation（ownerRunId/nodeId）；不能凭任务文本搜索历史。关联由调用方按 §10.2 持久化保存和传回。新请求 ID 可不同，仍按 §10 去重。仅复用原始执行的已提交 succeeded、cleanup confirmed、effects 非 unknown、完整且符合当前 outputSchema 的结果；拒绝链式引用（调用方直接引用原始执行）。原结果不变，review verdict 原样保留，succeeded 不等于 PASS。

复用前校验当前 owner/branch 授权、相同 correlation、任务与语义输入摘要、Agent/资源/模型/工具/权限有效快照及工作区证据；当前权限收窄或证据不全时拒绝，不回退执行。工作区只复用经过证明的相关输入与输出：读审查需验证被审查 spec/diff/文件内容仍一致；写任务需验证实施产物及相关状态仍存在且与完成时一致。使用现有工作区 lease 和有限文件内容哈希/HEAD+dirty 状态，具体输入/产物清单从实际 SDD fixture 冻结；只用 HEAD 或 mtime 不足。外部进程可能修改文件，无法确认稳定证据时拒绝，不能宣称通用副作用复用或文件级隔离。哈希准备在锁外，准入时重新确认 lease、证据及当前策略；不在事务锁内等待网络/模型。

Reuse 不创建 SDK Session、不启动 runner、不 prompt、不执行工具；作为新请求的独立终态记录，原子 admission manifest 内包含完整复用结果与源引用（§8.1）。其初始 state 直接为 succeeded、cleanup confirmed、availability closed、effects none_observed（本次无执行），没有 queued→succeeded 的普通执行状态边；原执行效果与历史 usage 通过引用查询。新执行 modelRequests=0，其他本次可证明为零的计数可记录零，未知原费用不得补零或重复计费。复用 Handle 不可 resume/follow-up/steer；需继续原 Session 时显式使用原始 run/attempt 并按原控制条件处理。禁止把复用包装为新 reviewer 执行。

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

`effectiveTools = exact requested ∩ host allowlist ∩ owner ceiling`，任意请求项不能满足即 reject（不隐式降权导致任务误判）；零工具合法。宿主 ceiling v1 由可信用户开关和 API owner 层确定，未来 workflow 可传只收窄的 profile，v1 不实现通用动态 policy registry。`read/grep/find/ls` 是原生只读候选，`write/edit` 明确写；Hashline、MCP、任意 shell 包装、延迟工具默认不允许。所有受信扩展都需声明 tool source，禁止同名替换（唯一例外是已验证 Approval Gate 的 bash）。P0-02 必须明确记录是否存在可覆盖实际副作用前全部受支持入口的公开 pre-dispatch hook、签名、调用顺序和 canary 证据；存在则对执行时 name/source/owner 校验；不存在则仅允许静态注册、无 indirect/dynamic hooks 的经过探针验证的工具集，并在每次模型请求/turn 检查 callable。不能声称在可信扩展可主动绕过 SDK 的场景有强隔离。P0/P6 注入恶意测试模型直接调用隐藏/未声明工具，真实副作用必须为零。

### 6.2 Gate 集成方案（不创建第二套权限引擎）

当前 Gate 0.1.6 `index.ts` 用 `createBashToolDefinition` 替换 bash，在 execute 内生成最终 command/cwd、dangerReason、uv guard，再用 spawnHook 校验；`src/dialog.ts` 拒绝非 TUI。v1.3 子 Agent 必须 mode=print、hasUI=false，禁止传入主 UI；明确受信 Gate entry 加载，真实 sourceInfo 对账。P0-05 另检查 child 无交互命令/审批 UI/挂起审批请求：现有 Gate 工厂可能创建空队列对象及注册 user_bash hook，不要求假称对象不存在；若实际注册交互命令或挂起队列则最小修改 Gate 使 headless 模式不暴露该入口且危险命令立即 deny，验证 pending=0、无 timer/listener 泄漏，父 TUI 不退化。父环境 `PI_SUBAGENT_CHILD` 是进程级，不设置/改写，不能借它判断进程内 child。`extensions:[]` 不影响宿主要求的 Gate；用户选择的扩展不得重复注册 Bash。缺失 Gate/注册冲突/初始化异常/未知 shell 设置或版本，含 bash 的 run 必须在 prompt 前 fail closed。不得退回裸原生 bash 或让模型改用其他外部执行器。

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

`@jackice/pi-ui` 已有 Panel(theme, props), StatusLine(theme, props), TreeList, fromPiTheme, sanitizeText, wrap/truncate/displayWidth；消费实测版本的根 export。用户报告 0.5.0 另有 EditView、TodoView、ApprovalView、adaptHashlineDetails、SegmentBar、InlineGauge；P0-01 生成完整清单。已有 EditView 优先直接复用，不列为未来交付；TodoView/ApprovalView 仍由各业务 owner 使用。优先由 Subagents `ui/card.ts` 组合，不先改 pi-ui。ToolCard/CodeBlock/OutputBlock 在上传计划中是待交付能力，不能强依赖不存在的 API。纯 view 无 I/O、网络、timer/订阅、无 SDK Session 对象；状态/事件由 host 管理。旧 UI 版本不得强行同步升级，按实际混合依赖 pack 测试。任何新共享组件只有两个实际消费者才提升到 pi-ui，独立版本发布、兼容原 exports。

```text
╭─ Subagent · 2 runs ─────────────────────────╮
│ ✓ scout      18s · 3.2k · completed          │
│ ● reviewer   32s · 5.8k · read runtime.ts    │
╰──────────────────────────────────────────────╯

[existing TODO HUD]
Agents: 1 running · 1 done    /subagents inspect
[existing editor and footer]
```

示意而非实际截图。主工具行紧凑显示状态、agent、任务摘要、耗时、已知 usage；展开显示有限 recent tools/结果；独立 `/subagents inspect [runId]` 用原生 public `ctx.ui.custom` 查看选定子 Session 的文本 transcript/工具记录，仅真实 TUI 可用；支持关闭/取消/steer 当前 run、reattach、历史 resume/follow-up，显示控制 receipt。不抢占默认 Ctrl+O；工具行用宿主 expand 状态，Inspector 采用原生 keybindings，Esc 关闭优先，取消显式确认目标，不误取消父任务。若阻塞期间 slash command 不可进入，P0 验证公开快捷键/overlay ；R1a 后台运行中真实 Inspector、stop/steer 必须可用，R1b 前台实时显示与 Esc 取消必须可用；若现有使用依赖前台实时 Inspector 则也为迁移门禁。不得用历史查看代替后台实时控制，不虚构按键。

### 7.2 pi-tool-ui 接入

上传计划的 D02/D07/D09 约束保持：pi-tool-ui 不注册执行工具、不消费伪造父 events、不重读文件、不还原 compressor 丢失的数据，当前仅顶层 renderer。Subagent 自身 `registerTool` 拥有 `subagent` 名称和执行，不由 pi-tool-ui 接管；自定义 renderer 可直接声明在自身 tool definition（P0 验证 API），不要为 read/write/bash 再注册 resolver。主工具 card 的 model-visible content 始终是精简最终结果，details 仅有 bounded display metadata；流式 onUpdate 使用真实 SDK tool update callback，确认 partial 是否会进入模型历史；不能增加重复对话消息。

Child ToolFrame DTO: `{runId, childSessionId, toolCallId, occurrence, name, phase:'start'|'update'|'end', args?, content?, details?, isError?, durationMs?, sequence}`；occurrence 由真实 start/end 配对，跨 child ID 不碰撞。仅消费 public session events 证实可见字段；未取得 final authoritative result 时标 unknown/预览，不推断 exit code、文件字节、行号或精确 Diff。`partial` 是最新 snapshot（非拼接），end 终态覆盖迟到 partial；如 SDK 有后续 hook 改写，以真正进入 child transcript 的最终记录校正。历史不借当前 cwd。默认只显示普通安全文本，复用 Panel/StatusLine/已有 EditView（仅实际结构化 Diff 契约匹配）。

可选的 pi-tool-ui 纯 adapter 增量（不是已有 EditView 的延期）：若 pi-tool-ui 实际源码已有稳定纯 adapter/render API，新增明确 public `renderToolFrame`/同等入口，在其仓用子 Session fixture 验证，保持原 resolver 行为。若尚无，v1 使用相同 pi-ui 基础组件构建紧凑工具详情，明确不声称完整五工具卡片复用。该扩展不可获得 child AgentSession/execute 权限，不作为 Runtime 硬依赖。仅有未来计划不能阻断核心发布。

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

所有路径来自严格 UUID/ownerHash，不接受外部任意文件名。单 owner batch：所有请求继承同一入口绑定的 owner，跨 owner API 明确 UNSUPPORTED；无跨 owner 原子事务。controller lease 已持有时不得再按 admission→owner 获取同一长寿命锁；控制租约锁是独立长寿命资源，任何 admission/run 文件事务不得等待 controller 锁。事务锁只有 admission→run，普通 batch 不获取多个 run 锁；新 run 由完整 batch manifest 一次原子 rename 建立，索引为派生数据。SDD 的受信 requestId 对账在同一 admission 锁下读取权威记录，索引缺失时按已提交 manifest 复核，并按 §10.2 返回提交状态与原 handle。已有 run 的 resume/follow-up 单 run 在 admission→run 下校验最新 attempt。每个事务锁非阻塞尝试或有界等待（初始 2s，P0 冻结），失败释放已获锁并返回 CONFLICT，禁止 await provider/IPC；reconciliation 若需 admission 必须释放 run 后按顺序重读。锁内重读有效 controller epoch/lease 证明；撤销与 mutation 的线性化点为同一 admission 事务，旧控制者不得提交。批次在 commit 前任何失败仅清临时文件，不存在部分准入；commit 后索引失败重建、不回滚已准入任务；随后独立启动，不承诺物理启动原子性。admission lock 内校验 capacity/workspace/requestId，完整 batch manifest 原子 rename 后才可 launch；manifest 包含全部请求 canonical hash、run/attempt IDs、owner/branch、cwd/lease、deadline、资源摘要。写索引失败不重复准入：在锁内扫描 committed admissions 重建；同 owner+requestId 同 hash 返回原 handle、不同 hash CONFLICT；不以 epoch 或内存缓存淘汰幂等记录。resume/follow-up 同样使用 admission 事务且验证旧 attempt 是最新。批次包含已存在 request 时仅全批内容完全一致可 replay，否则 conflict；不部分复用。控制者在每次启动前检查 admission 已提交、attempt 尚无 claim。runner 以排他创建 claim；任何重复进程在 prompt 前失败。host 启动后断线不可再次 spawn 同 attempt，未 claim 也须确认 launch 不再可能到达（见 §8.2）。

state/result 原子同目录 tmp + rename；关键 admission/claim/result/state/control commit 在 P0 证明 `fsync` 文件与父目录可用并使用，故障注入验证进程 crash 边界；不承诺断电/硬件损坏事务。先 durable result，再 terminal state，再 publish/resolve；result 已写但 state 未 commit 时只按可核验 result hash/identity 和退出证据对账，不重放。落盘失败禁止宣布成功；活动 runner 停止后续调用，报告 PERSISTENCE_FAILED/cleanup unknown，保留原始 native transcript。坏 JSON/未知版本/半截 control tail 不执行、不覆盖旧证据；JSONL 完整行校验，尾部损坏标 diagnostic。终态 immutable；修正 cleanup 用独立 reconciliation。原生 Session 存储不自行写 JSONL。

复用使用同一 admission 事务：校验源终态/权限/证据、保存 `reuseFrom` 与结果副本（仅已有限大小的输出/structured，不复制 transcript），把复用项作为初始 terminal 一并写入 batch manifest；manifest 是该结果的权威，派生 result/state/index 可重建，不能因派生写失败启动 runner。复用项不占运行/队列容量且不持有长期 lease；校验期间仍遵守工作区冲突规则。混合 batch 全部校验成功才提交，任一复用拒绝则整批准入失败；已提交重复请求返回原 Handle。源运行存在引用时禁止删除其必要结果与证据。F42/F43 覆盖提交前后 crash、拒绝和零实际执行。

### 8.2 进程与控制租约（本地可信同 UID 模型）

P0 验证 macOS arm64 上可用的原子进程锁、OS PID+start identity、进程组及 Unix domain socket。默认选短路径 UDS（私有 0700 runtime dir，0600 endpoint），一 runner 一个 endpoint；不引入服务守护进程。若 P0 无可靠短路径/锁/身份方案，停止并保留上游，而不是用 PID/heartbeat TTL 推测。锁用经过探针验证的 OS advisory lock（若无公开 Node/Bun 能力，允许使用固定、审计过的最小锁工具/库并证明 pack/退出释放；不得用不安全 stale lock 删除模拟）；锁持有区只做有界同步文件事务，不跨 provider/tool await。每个 agentDir admission lock、每 durable owner controller lock、每 run launch/reconciliation lock，controller 锁与事务锁分离，事务固定 admission -> run；禁止持有事务锁等待 controller 锁或另一个 run 锁；详见 §8.1；控制连接需持有有效 controller 锁证明（P0 明确可验证的 challenge/lease 握手）。锁释放前撤销当前连接控制权；新 controller 先锁再握手，runner 以新 leaseId 原子替换旧，旧命令拒绝。不同 owner 只读查看明确授权的历史，不控制。所有锁的实现必须在 P0 冻结具体库/调用/跨进程证据；没有可靠实现不得开始 P2。

启动：host 持久化 admission，再记录 launch intent（attempt/nonce/parent identity），用 P0 验证的 SDK executable/entry 直接 argv 启动，不通过 shell 拼接。只传 manifest 路径和版本，任务/密钥不进 argv；runner 从私有文件读 nonce 与配置，验证 owner、hash、claim，建立自己专属 process group/endpoint，记录 PID+OS start identity，再绑定 SDK，ready handshake。parent 崩溃不影响已 claim 的 background；前台 detached 通过 controller socket 断开 + 已验证 owner death 请求 cancel。foreground 在主动 reload/switch 时亦显式 cancel；暂时网络/IPC 抖动不得误杀 background。launch intent 后 host crash、runner 未 claim：新 host 不能确定 launch 未发生时标 unknown、保留 capacity/lease，等待认证 handshake 或 OS+进程启动证据及人工核实；不得超时二次 launch。P0 必须演示此窗口最终有清晰可操作的核实路径，不允许永久无解占用。queued 无 intent、父确证死亡则记录 interrupted。runner ready 失败记录真实错误，不 fallback。

识别 live：协议握手同时核对 run/attempt/nonce、owner、协议版本、真实进程启动身份及 endpoint；PID alone、socket 存在、heartbeat 均不充分。dead：原始进程身份明确消失且无同 attempt claim holder；清理 shell 后代需额外证据。unknown：任何权限错误、身份不匹配、临时 IPC failure；只读展示、禁止冲突写和清理。kill 前再次验证身份与 group，PID reuse 测试；不向不明进程发信号。人工核实操作 `doctor` 输出必要身份/lease/证据，用户明确确认 cleanup（记录时间、依据、影响），不得伪造原 run 成功。真正残留须先外部处置；未知 run 不自动 GC。

### 8.3 Wire contract 与事件同步

UDS length-prefixed UTF-8 JSON（4-byte big-endian length，1..128KiB；超限/非法 JSON/重复 key/版本不符关闭连接，无分配超限 buffer）。每消息 `{v:1,type,runId,attemptId,requestId?,leaseId?,seq?,payload}`；认证后允许 snapshot、subscribe、control、result_get；后者按指定偏移请求，响应为 result_chunk。固定结果模式纳入协议 v1 握手兼容性标识；此前不含该模式的草案端点或不认识必需类型的端点拒绝会话并报 PROTOCOL_MISMATCH。只有已认证的 controller 可 mutation；read-only observers 不可控制。请求 reply 一次；runner 仍活但连接断开时 host 不重派发；reconnect 先 subscribe（buffer bounded），再 RunSync(snapshot,watermark,latestTools,result)，丢弃 <=watermark，gap 重取 snapshot。无全量 chunk replay；semantic events 包括状态、工具 start/end 摘要、control、terminal，单调 seq；tool partial 为最新有界快照，可合并/drop，不能丢 terminal。慢客户端队列上限 256 frames/1MiB，超限 disconnect 后重连；控制结果以 durable receipts 为准。日志每 attempt semantic events ≤4MiB，超限保留 terminal/controls/关键状态与明确截断标记（滚动旧 segment，不删除幂等 control receipts）；不保证任意历史 streaming replay。控制 journal/元数据预算每 attempt 1MiB，超限拒绝新 steer，不阻断 cancel/terminal，预留终态空间；不因 cap 自动删除幂等记录。协议读写 timeout、连接取消与 close 全部测试；无空闲 polling；仅存在 active detached/unknown 时有界 reconnect backoff（1..10s，最大 60s 后等待显式 reattach，UI 标 disconnected）；后台无父连接时不依赖心跳继续执行。

**帧大小与终态查询。** 发送前按完整 envelope 的实际 JSON UTF-8 字节数检验 128 KiB 上限，计入转义、元数据与编码开销。wire 同步回复携带同一序列化点的 snapshot、watermark、有界工具预览及终态结果引用；先缩减可选预览和摘要，必要时返回空预览，标记裁剪。各必填字段保留身份和状态语义，并在生成 DTO 时限制源字段长度。wire 终态通知携带同一不可变结果引用，含 attemptId、结果字节数与 hash；取得并验证结果后才构造公开 `RunSync.result` / terminal `RunEvent.result`。断线时，本地 `wait` 也可从已提交文件取回结果。

`result_get` 带已授权的结果引用和偏移；`result_chunk` 按 requestId 对应请求，payload 为 `{offset,totalBytes,sha256,dataBase64}`。每帧最多携带 64 KiB 原始字节，完整 envelope 仍按 128 KiB 检验。引用元数据不符、非法偏移或组装后 hash 不符时关闭连接并报完整性错误；版本或必需帧契约不兼容才报 PROTOCOL_MISMATCH。结果序列化上限为 1 MiB，提交前验证编码大小。文本依 §4.1 有界截断；结构化结果超限按 OUTPUT_INVALID 提交有界失败结果。客户端限量组装、校验连续偏移、总长和 hash，再解析和校验 DTO；读取失败保留重试路径。事件同步和去重沿用原 watermark 规则。跨扩展总线若采用限长消息，也使用结果引用及有界取回；进程内调用保留原 DTO。F27 同时覆盖大工具预览、含 JSON 转义的接近上限结果以及断线后精确取回。

### 8.4 历史、交付及资源

终态 runner 正常退出，不保留 parked 空闲进程；原生 Session 文件保存以支持后续 reopen。completion `wait/result/history` 以持久化 terminal 为权威；UI 通知可重复到达但按 attempt+terminal revision 去重，不能多次消费/写父历史。崩溃后同 owner 可以查询结果，不向新分支主动投递。active/最近 32 terminal snapshots 内存缓存，历史分页 100；request 索引按需读取，无 256/epoch 长会话限制。原生 transcript 可能增长，README 说明保存代码与工具输出，默认不自动 GC；只允许用户清理确认终态且无待恢复引用的记录；删除 idempotency 历史必须明确用户知悉不能再保证旧 request 去重，默认保留 compact tombstone。资源计数（listener/timer/socket/child process/lease）在终态和 reload 可检查。不得把 parent disconnect 当成功或失败。

Usage 以 child SDK 真实 assistant request usage 为权威；使用稳定 message/entry identity 去重 final update，区分 normal、retry、compaction；不得把 cacheRead 与 input 在不清楚 provider 定义时二次计入。P0 采样 `message_end`/session entries/compaction usage，P2 对照 SDK /session 统计，证据不足字段留空、completeness partial/unknown。`estimatedCostUsd` 只是模型价格估算，不是 Plus/OAuth 账单；真实费用未归因时报告 unknown，不报 0。父原生 footer 不修改、不假装包含 child usage；子运行卡独立显示，API 分别返回。真实付费测试需用户显式授权；默认使用确定性本地 provider、无网络的 fixture，禁止用用户 OAuth 自动执行 benchmark。

## 9. Agent 模板与 Superpowers 融合

| 模板 | tools | required skills | optional skills | 行为 |
|---|---|---|---|---|
| scout | read,grep,find,ls | 无 | 无 | 代码探索，输出路径与风险 |
| architect | read,grep,find,ls | brainstorming | 无 | 分析、提出问题；主 Agent 与用户交互，不在 child 等待用户 |
| planner | read,grep,find,ls,write | writing-plans | 无 | 生成计划；只在有写授权时输出文件，不硬编码审批 |
| worker（developer 可作为迁移别名，仅在无冲突时） | read,grep,find,ls,write,edit,bash | test-driven-development,verification-before-completion | systematic-debugging | 实施与证据；Bash 不可用则不能声称测试已执行 |
| reviewer | read,grep,find,ls | 无（审查要求在 Markdown 正文） | 无 | 独立 fresh；不修改、不调用任意 shell；接受 caller 明确提供的 diff/test 证据 |
| oracle | read,grep,find,ls | 无 | 无 | 第二意见与架构挑战 |
| tester | read,grep,find,ls,write,edit,bash | test-driven-development,verification-before-completion | systematic-debugging | 实际测试与证据 |
| spec-reviewer | read,grep,find,ls | 无（专用 spec 审查正文） | 无 | 独立规格审查 |
| quality-reviewer | read,grep,find,ls | 无（专用质量审查正文） | 无 | 独立质量审查 |
| integrator | read,grep,find,ls,write,edit,bash | verification-before-completion | 无 | 集成与验证，不自动 merge |
| evidence-auditor | 由迁移有效配置确定 | 由实际资源确定 | 由实际资源确定 | 保留现有证据审查角色，未确定工具不得擅自默认授权 |

上表为新模板建议，不覆盖迁移角色的实际权限。R0 reviewer/scout 在 P1 交付最小 Markdown 正文与无 required skill 的可运行资源；P5 完善审查 prompt/输出 schema，禁止引用未交付的 spec-design、spec-compliance-review、code-quality-review。requesting-code-review/receiving-code-review 不是独立 reviewer 的等价技能。用户已报告存在 brainstorming、writing-plans、test-driven-development、verification-before-completion、systematic-debugging、requesting-code-review、receiving-code-review；P0-07 逐个验证路径、hash、引用依赖，P5 不复制第二套专业技能。

所有角色为普通资源，用户可新增/替换，不由 runtime switch(agentId) 判定行为。Reviewer 获取代码、明确任务/spec/plan、基线与目标差异（主 Agent 可执行已授权 git diff 并传递相关文本；大差异提供可读 artifact 路径与哈希，不假设存在 `git_diff` 工具）；不将 implementer 自评作为唯一证据。提供 `schemas/review-result.schema.json`（verdict pass/fail/blocked，specCompliance pass/fail/unknown，codeQuality pass/fail/unknown，findings 数组含 severity/path/evidence/description，testsEvidence 字符串/unknown）；通过必须无 blocker、高风险且两项 pass，有实际证据，不允许空证据伪造。结构化校验只检查数据与一致性，不保证模型判断正确。主 Agent 负责依据 Skill 进行独立 review、修复、复审；Runtime 不强制所有外部 Coding 都经过 Reviewer（未来 Workflow 才能程序化 gate）。用户现有「所有 Coding 任务独立 Reviewer」继续通过实施纪律/用户规则落实。

Brainstorming 在子会话的定位是独立意见与问题列表，而非 headless 里直接审批或连续对话。主 Agent 可以使用相同 Skill 进行交互澄清；Spec/Plan 审批使用已有用户交互，不把审批门禁混入 Runtime。TDD 保留红/绿/重构与验证证据，测试无法执行则 blocked，不允许 mock 成功代替真实测试。Skill 文件复制/改写检查授权与许可证，删除原 Superpowers 全局 bootstrap 前先验证自己的主 Session 仍可用必要技能。若存在上游 skill 的固定 agent 名称、绝对路径、脚本，替换为通用资源引用或移除未提供能力，不做运行时依赖。

## 10. Model-facing Tool、用户命令与迁移

唯一 `subagent` tool 的候选小 schema（P0-A 的 U02 决定是否追加 validate/chain，P0-F 验证并冻结 action 集；P1-03 仅实现已冻结集合，其余拒绝；`src/integration/tool-schema.ts` 为唯一输入 schema 来源，tool.ts、校验和测试共用）：`action:list|run|parallel|status|wait|cancel|steer|follow_up|resume`。list 返回最多 32 个角色摘要（更多用用户命令）；run `{agent,task,mode?,deliveryId?}`；parallel `{tasks:[{agent,task}],mode?,deliveryId?}` 仅只读批，返回项按 §4.1 输入顺序对齐。所有模型 action 及批内项拒绝直接传 `reuseFrom`、`outputSchema`、`correlation`；`deliveryId` 只选择本 owner/分支已授权的 SDD 交付与已绑定节点，缺少绑定、节点不匹配或当前节点含糊时拒绝；status/wait/cancel/steer 指定 runId+attemptId；steer/follow_up/resume 需要明确 message；follow_up/resume 仅允许用户授权继续、禁止自动重复原任务；用户未要求恢复未知副作用时拒绝。无任意 tool/model/extension/cwd/permission override，严格互斥字段、未知拒绝。普通模型调用和 SDD 路由的宿主入口均使用固定 UUIDv5 namespace `c8a4f0e2-ec11-5c95-bc86-1f89f3cd929a`（本项目常量）；name 为 UTF-8 canonical JSON array `["pi-subagents/request/v1",ownerSessionId,originBranchId,parentAssistantEntryId,toolCallId,action,itemIndex]`，itemIndex 单任务为 0，批次按原请求顺序 0 起；批次 ID 使用同 tuple 但 domain 为 `pi-subagents/batch/v1` 且 index=-1。RFC 9562 UUIDv5，使用确定性库或 SHA-1 namespace bytes+name 并设置版本/variant；不含 epoch/PID/时间/随机值。parentAssistantEntryId/originBranchId 必须来自实际持久化且跨重启可重复的宿主身份；P0-02 验证真实工具重放、分支、toolCallId 重名、批次顺序；无法证明时模型入口该操作 fail closed（阻断对应 R1），只允许可信 API 明确稳定 requestId，不随机补键。control commandId 同理使用独立 domain `pi-subagents/control/v1` 并含目标 runId/attemptId；API caller 自带 UUID；SDD 受信入口按 §10.2 记录首次派发的 API UUID，恢复时按该记录找回原始调用。规范请求摘要 SHA256(RFC 8785 canonical JSON，排除非语义 transport 字段，含 agent/task/mode/cwd/schema/deadline/correlation/reuseFrom/目标 attempt 及批内顺序；不含当前解析时刻/可变 epoch)，同 owner+key+摘要重放返回已有 handle/receipt，不重新解析导致新执行；不同摘要 CONFLICT。首次解析后的 resolved snapshot 独立 digest 固定。`follow_up` 是模型工具 action，`followUp` 是 TS API 方法，`follow-up` 是用户命令，映射同一实现。foreground 等待 `WaitOutcome`（只有 terminal 才作为终态返回，其余显式不可用/等待取消）；onUpdate 真实 partial；background 持久化准入后返回 handle，wait 单次 final。`executionMode:'sequential'` 验证宿主，不影响内部有界并行。父 abort 取消本次 foreground 批，不取消已独立准入的 background（若 abort 发生在准入完成前，不得创建任务）；后台 wait abort 仅释放 waiter。model-visible content 精简，details bounded，不追加伪造父事件。status 返回真实 state/cleanup/usage；终态 result 按 §4/8，不能通过通知自动重发任务。

用户 `/subagents list|status|inspect|cancel|steer|resume|follow-up|reattach|history|reload|doctor`。inspect 提供 live tool/transcript、当前尝试、结果、断线/cleanup 状态；cancel/steer 精确目标；resume/follow-up 需要非空新指令及明确确认，保留旧 attempt。doctor 不发模型请求、不自动安装、不修改生产；显示本机版本、有效权限、Gate source、run/identity/lease、unknown 核实步骤。短命令名与 keybinding 实测，不侵占 Ctrl+O/TODO。后台完成只在正确 owner 控制者显示紧凑通知，结果可检索；自动唤醒非默认。

### 10.1 配置迁移

迁移：旧 agent frontmatter `name→id`，description/tools/model/thinking/skills 映射；原 skills 默认 optional，用户确认 required。`async` 映射用户选择 mode（角色级默认若确有需求才加字段）；`systemPromptMode/inheritSkills/extensions/excludeTools/permission/defaultContext/memory/allowedAgents` 等无等价字段逐项报告，绝不静默忽略安全配置；缺少 tools 必须明确白名单。dry-run 输出新 Markdown、差异、阻断项，不改旧文件、不导入旧活跃 run。保留旧历史。生产切换：停止接收旧任务，确认所有旧后台运行及子进程终态，备份实际 settings/agents/lock/入口；退出 Pi；移除旧所有发现入口；安装已验候选 pack，doctor 验证单一 tool owner，逐项验证用户清单。失败时停止候选 foreground/background、核实 cleanup，再恢复旧入口与锁，避免两个 runtime 同时控制或写同 workspace。未确认清理不得自动重启冲突写任务；用户明确决定切换。旧包仅隔离 baseline，生产无依赖。

逐角色迁移表（P0-A 生成实际值，本文不猜测 10 个 overrides 或 7 个文件的具体配置）：

| 旧 canonical role | 新 ID | 必核对特性 |
|---|---|---|
| reviewer | reviewer | 独立审查、只读与现有模型 |
| evidence-auditor | evidence-auditor | 证据/外部工具依赖 |
| oracle | oracle | 模型与上下文、fork 如实际使用 |
| architect | architect | 三项 inherit* 报告已启用，核对有效值 |
| planner | planner | 三项 inherit* 报告已启用，核对有效值 |
| worker | worker | 三项 inherit* 报告已启用，TDD 与写权限 |
| tester | tester | 测试工具及模型 |
| spec-reviewer | spec-reviewer | 审查正文、只读边界 |
| quality-reviewer | quality-reviewer | 审查正文、只读边界 |
| integrator | integrator | 写/测试/工作区权限 |

P0-01 用安装包的实际 resolver 或等价可验证导出收集 builtin/package/user/project/agentOverrides 层，包含用户与项目 settings、field-level merge、scope、禁用/alias、默认 model/thinking、modelScope、systemPromptMode、tools/excludeTools、extensions、skills/inheritSkills、inheritProjectContext/inheritGlobalContext、defaultContext、async、permissions、timeout、memory、nested 等；实际 7 个文件逐一记录路径、ID、hash、与 overrides 的交集，不能假定 7+10=17 个角色。生成 `migration-effective.json`（脱敏）与差异报告：old raw/source/effective → new canonical/effective → equivalence evidence → accepted difference / blocked。旧角色继承行为以有效结果为准，不以模板默认覆盖。一次性转换，不永久支持旧 settings schema；无法表达的字段必须补最小 canonical 契约/探针或用户明确签收差异（安全限制不可放宽）。P1-04 dry-run 对每个角色比较实际 provider 请求工具/系统指令摘要及模型范围；F35 验收。保持旧配置备份、实际切换/回滚按前文。

### 10.2 SDD、Workflow Scripts 与 Chain：兼容行为，不建设新 Workflow Engine

本轮用户本机复审报告 `references/execution.md:36` 明确依赖 runtime-replaced/owner-exited 后 resume 或 reuseFrom；`workflows/task.js` 的 completed() 使用 ok/stopped/detached/interrupted/structuredOutput，并按 results[0]/results[1] 区分 spec/quality。上述为用户报告，P0-A 复采原文件与实际 0.90.0 语义。成功结果复用是必需迁移能力，不能用新父 assistant entry 派生的 UUID 替代。调用方保留原 SDD 节点关联和源 Attempt；活任务 reattach，失败/中断按 §4.5 人工明确继续，已成功任务按 §4.5.1 复用。没有可靠源引用或证据则明确阻断，不自动重跑。

| 旧字段 | 新字段/判定 |
|---|---|
| ok | WaitOutcome.terminal 且 state=succeeded；不代表 review PASS |
| stopped | 仅权威取消/停止结果按旧 completed() 实际语义映射；不得把请求已接受或 wait_cancelled 当停止 |
| detached | 后台 Handle/availability；尚无终态不得判 completed |
| interrupted | 仅权威 terminal interrupted；unavailable、wait_timeout 不是 interrupted |
| structuredOutput | terminal RunResult.structured，保留原 verdict 与 schema 校验 |
| reuseFrom | 显式 ReuseReference 与稳定 correlation，按 §4.5.1 校验 |

优先改写 completed() 使用新判别联合，而非生成含猜测布尔值的旧结果；若选兼容 adapter，P0-E 对实际旧谓词逐分支验证，无法证明的分支阻断。外层 async 等待和 reviewer 数组索引必须与旧行为一致。

当前用户报告 `subagent-driven-development/SKILL.md:61–63` 依赖 `action:"validate"`、`runs.run/runs.all` 与外层 `async:true`；0.90.0 包含 workflow-script-process.cjs / workflow-script-worker.cjs 和 docs/workflows.md。这是已知迁移必需场景，不得列为未知可选。P0-A 读取实际 SKILL.md、递归引用的 prompts/scripts/chain definitions、真实调用日志（脱敏）、0.90.0 schema 和授权边界；列出每个实际调用、输入/输出/等待/审批/失败/恢复语义，记录 fixture hash。不能仅凭三个名字断言完整兼容。

默认候选由现有 SDD Skill 配合受信窄入口执行。P0-A/E 用仓库的 `references/execution.md`、`workflows/task.js` 和本机 0.90.0 验证外层 `async:true`、worker `worktree:false`、逐步 await 和完成通知的实际行为。U02 比较改写 Skill 配合受信入口与最小兼容 adapter，P0-F 按实际 fixture 冻结入口和 action。若启用 `validate` / `chain`，使用 §10 的同一输入 schema；validate 只做静态校验，chain 只支持已确认的单 owner 固定步骤。顺序推进、父验收和失败停止由 SDD 调用方承担，禁止任意 JS eval/动态 import 和通用 runs.* 执行器。

**工作树与产物。** U02 默认选 B，保留异步实施，将写入从现状的父 cwd 改到父代理或 Worktrunk 在明确授权下准备的独立 Git worktree。用户在受信入口确认 owner/分支、交付 ID、worktree、当前任务及获准角色；宿主复验仓库、realpath、分支、BASE 与授权后，经 API 传入 cwd。父代理在该 worktree 核对产物和测试并生成审查包，spec/quality 在同一 worktree 读取证据，父代理按交付授权接收产物。U02 在 decisions.md 单独记录旧/新路径、审查包与产物回收方式、用户签收；P0-E 验证主会话可继续工作、终态可查询且文件可交付。A 保留父 cwd，只能提出为策略变更 ADR：证明父会话及其他受支持入口全程服从同一排他 lease，含已在途写操作、断线重连及未知清理，获用户批准并修订 §4.3 后方可选。受信入口身份和 runtime 内部的 lease 本身不足以约束父工具。未签收 B 且 A 未达到条件时保留旧 SDD；P1 的生产契约不得冻结。

**结构化判定与独立审查。** 受信入口按交付、阶段与角色从受控模板注入固定 schema，运行与恢复均核对 schema 摘要；缺失、未绑定、被替换或越界的 schema 拒绝准入。SDD 的 verdict 只消费已绑定节点的权威结果；缺失或非法报告阻断推进，合法报告仍须通过原 verdict 和父核验。新轮次要求独立 fresh reviewer，恢复既有轮次须走用户确认的受信入口，由其读取节点记录注入 `correlation` / `reuseFrom`，并清晰标注原审查记录。普通模型调用、`deliveryId` 本身及新轮次选择均不能启用复用。

**重启前后的关联记录。** 默认由 `src/integration/sdd.ts` 持有受信绑定、角色 schema、原子节点记录和对账，调用既有 runtime。沿用已登记交付根下 `.pi/sdd/<delivery-id>/`，`deliveryId` 即 `SDD_DELIVERY_ID`。复用 `scripts/sdd-workspace`、`scripts/task-brief`、`scripts/review-package --worktree` 与现有证据字段（范围、BASE/HEAD、Git 状态与文件摘要）。`identity.json` 保留交付身份和 BASE，`progress.md` 继续供人审阅，运行关联单独落在同目录 `runtime-nodes.json`。交付记录的权威位置绑定在受信宿主配置；节点文件受限于受信宿主写入，实现须证明模型及子代理授权工具无法改写或替换权威绑定与节点证据，否则将权威运行状态保存在受保护的 agentDir、交付目录只保留派生引用。按交付/节点串行校验与创建记录，避免并发调用为同一节点生成多个请求；显式批准的新实施或复审轮次使用不同节点标识。派发前原子持久化交付 ID、稳定 `correlation.ownerRunId/nodeId`、owner/原分支、API requestId、规范化请求、请求摘要和 worktree 证据。并行批在同一记录写全原始顺序和各 requestId，再调用 `spawnMany`。收到 handle 后写回 runId/attemptId；准入已提交但 handle 回写前崩溃时，通过同 owner 且有原分支访问权限的受信查询，按 requestId 读取 §8.1 的权威 admission，核对摘要、correlation 与批次全部槽位，再补记 handle。查询复用既有 request 索引与锁，区分已提交、确证未提交与未知。仅在原派发方确证退出或失去准入权后，才可判定未提交；用户明确继续且当前授权有效时使用原 ID 和原规范化请求。未知维持待对账。活任务 reattach/等待，成功且文件证据匹配时按 §4.5.1 复用，失败或中断按 §4.5 由用户明确继续。记录仅保存节点身份、输入证据与引用，调度及验收沿用当前 SDD 调用方。

P5-04 交付实际 SDD 改写或 adapter、既有 chain 映射、工作树及审查包交接、结构化判定与关联记录恢复。F36 使用真实 fixture 覆盖异步实施、父核验、并行审查、修复复审、终态查询、非法 schema/结果、取消及崩溃恢复。实际流程证据不足或无法满足核心行为时，保持 R1 阻断并保留旧扩展。

## 11. 实施任务与可执行门禁

每项任务先写失败测试，独立 Reviewer 审查规格与代码质量；每个 gate 有实际命令、输出、版本、原始脱敏证据、结论。P0 探针是最小垂直 slice，不允许变成全量重构；可独立执行，不需付费模型或生产修改。

### P0 — 基线与技术选型（硬阻断）

| ID | 探针 / 交付 | 通过标准 |
|---|---|---|
| P0-01 | 锁实际 Mac/Pi/Bun/Node/SDK/包/源码 SHA、版本与许可；A/B/C/D 隔离配置；用户实际功能清单 | 版本与实际 loader/exports 对应，明确当前依赖后台/恢复/审批/MCP/工作区/auto-wake、workflow scripts/chain、10 overrides/7 files 等；记录未支持项 |
| P0-02 | 公开 createAgentSession、settings/resource isolation、认证、fresh/open、bind/dispose、真实工具/compaction、native steer | 本地 deterministic provider + 已装 SDK，父子独立、实际 callable/source 与请求等价，安全恢复不重放，原生 API 签名编译；pre-dispatch 存否及 canary、跨进程稳定身份、thinking 实际值 |
| P0-03 | 同一 executor 最小 foreground/detached，真实 pack 启动、runtime executable、loader/认证与 settings | 两路径同 fixture 原生工具/结果/compaction、真实事件、ready/RSS/abort；不复制凭证、不私有 import |
| P0-04 | detached UDS/lock/claim/identity/process group，父 SIGKILL、runner SIGKILL、launch gap、reconnect | §8 锁和协议选型有可复现最小代码、身份与单写者证明，存活后台可接管，重复 spawn=0，清理可核实 |
| P0-05 | Gate 真实 replacement bash、source、uv/prefix、危险 deny、ordinary cancel/子孙进程、R2/R3 | 双路径危险 spawn=0，headless 无交互挂起且 pending=0，普通命令真实执行，取消不虚报、清理可证明；失败 Bash 档位 blocked |
| P0-06 | TUI 实时 tool update/HUD、后台 inspector/stop/steer、前台 Esc、switch/fork/tree/reload；与 TODO/Prompt/Tool UI 组合 | 真实 PTY 有界 UI/焦点/结果/控制可用；锁定 public hook，禁止历史查看冒充实时 |
| P0-07 | 扩展 API bus/facade、actual pack peer、第二个扩展调用、资源及 skills 清单 | 跨扩展 public contract 有实际调用、旧 epoch 拒绝；无第二 SDK；模板许可、required/optional、主 brainstorming 完整 |
| P0-08 | 上游 A/C 核心场景 baseline，候选两后端最小 probe，独立 Reviewer | §12 基线/阈值/场景冻结，选择 ADR（见下）；用户确认性能取舍与非核心缺失，不通过则保留旧方案 |

### P0 内部顺序、止损与用户决策

| 子门禁 | 顺序与输出 | 失败处置 |
|---|---|---|
| A | P0-01 + ADR-000 + P0-07 的静态资源/SDD 部分；归档、10 overrides/7 files、实际技能与 workflow/chain 清单 | 证据缺失先补；不可迁移核心功能则停止后续探针，提交决策 |
| B | P0-02，真实 SDK compile/资源/工具、pre-dispatch hook 存否与拒绝路径、稳定 request identity、native resume/steer | 核心失败停止 C–F；不得换 Agent Core |
| C | P0-03 → P0-04，实际 pack runner、身份/锁/IPC/claim、父崩溃、清理、两后端最小 probe | detached 两组合均失败，停止完整重构；仅隔离 R0 |
| D | P0-05 + P0-02/04 恢复控制补测，Gate headless 无挂起请求、write/worktree、取消 | 危险执行或恢复不安全即阻断相应 R1，停止写路径 |
| E | P0-06 + P0-07 剩余 API/资源 + SDD 异步写工作树、结构化判定及准入后恢复探针 | R1a/b 分开判定，核心缺失不通过 |
| F | P0-08，A/C/D 采样、B 最小探针、ADR 冻结、独立 reviewer | 未批准预算/路线或未关闭硬门禁，不进入依赖阶段 |

P0 默认零付费 dispatch，使用本地确定性 provider；每个具名 probe 最多一次初始验证与一次有明确修复假设的重测；按 probe 分配预算而非每个子门禁一律 2 小时。P0-A 由用户确认初始子门禁总额度 A/B/C/D/E/F 分别 2/4/8/6/4/4 小时（合计 28 小时），在额度内给各 probe 分配投入上限并记录累计人工/机器投入（不是生产运行 timeout，也不是完成时间预测），超出暂停并向用户提交失败证据、已耗资源与下一步选择；不自动展开无界探索。真实模型/API 成本测试需用户明确授权额度与任务数，未获授权保持 pending，不将账单未知写为零。所有决策写 `docs/decisions.md`，字段：ID/备选/证据/推荐/用户决定/日期/影响 gate。

| 决策 | 默认建议 | 冻结时点 |
|---|---|---|
| U01 build/fork/adopt | P0-A 并行评估薄封装与独立实现；Fork 有证据才纳入；用户决定 | A（F 复核） |
| U02 SDD/chain | 写落点默认 B：独立 worktree，须签收产物交付变更；A：父 cwd，须先完成 §10.2 策略 ADR、实测和批准。另冻结改写/adapter、固定角色 schema、受信恢复、通知与 action | A（F 复核；生产 P1 冻结前签收） |
| U03 技能来源 | 仅现有用户移植资源 | A |
| U04 fork context / MCP / nested / external CLI | 逐项使用证据决定 | A |
| U05 auto-wake / auto-worktree / 队列跨退出 | 默认不做；依赖即升级 | A |
| U06 付费测试 | 未批准前禁用 | 任一付费前 |
| U07 后端及容量/性能预算 | P0 对照后选唯一生产组合 | F |
| U08 R1a/R1b 实际交互与迁移差异 | 两者均必需，额外依赖逐项确认 | E/F |

P0 只允许在隔离 agentDir/临时工作区/本地确定性 provider，记录命令、真实 spawn count、实际 process tree、SDK 编译、事件/结果、PTY/资源。真实账号鉴权只验证不泄漏且需用户授权网络调用；未授权则真实模型验收 pending。危险测试仅无害 canary。源码路径与工具 fixture 固定，不用 mock 证明实际 SDK 行为。

**物理后端 ADR 决策（不得跳过）**：默认优先验证混合（foreground in-process + background detached），另测统一 detached（foreground 仅 wait）。若统一 detached 的功能、安全/取消/认证/pack 全通过且 §12 预算满足或用户明确接受测量开销，则选择统一，删除生产 foreground transport；否则仅在混合两路径皆通过且 foreground 支持场景无未解决阻断时选择混合。后台必需，任何方案缺 detached 不得进 R1。若二者都失败，不开始完整 runtime；保留旧包、只允许 R0 isolated preview 或最小修订重新审查。禁止静默 per-run fallback、Agent Core 重写、完整 CLI RPC 当默认 runner。ADR 固定唯一组合、runtime executable、入口/peer/锁/IPC/claim/恢复及控制 SDK 签名、最大并发和性能证据；任何变更重开门禁。

G0-Core=P0-01/02/03/07 基础；G0-Core/R0 为 P0-01/02/03 前台只读子集，另需 P0-07 最小资源证据，仅解锁 §11 的隔离 R0；G0-Detached=P0-04/08 + 选型；G0-Write/Bash=P0-05 与 native write/edit/worktree 探针分别通过；G0-UI=P0-06；G0-Resources=P0-07；G0-Control=P0-02/04/06 的 resume/steer/reattach。缺真实 evidence 标 blocked/pending；G0-Core+Resources 解锁 P1；P1 schema/DTO 冻结前还须在 decisions.md 关闭 U02 的写入落点签收、固定角色 schema 和受信复用边界，并确认 N1/N2/N3/N5（复用及旧谓词、唯一 action 集、批量顺序、模型 scope 的可表达限制），P0-E 最小 SDD 探针未证则禁止冻结生产 schema；P2 另需 Detached+Control，R0 前台切片按下述专用门禁单独验证。Bash/UI 可并行验证但 R1 前必须关闭。输出 docs/compatibility.md、ADR、baseline raw evidence、独立 reviewer verdict。

### P1 — Definitions / Policy（G0-Core + Resources）

| ID | 实施 | 验收 |
|---|---|---|
| P1-01 | package/strict tsconfig/lock/schema/DTO CI | strict compile、schema drift、真实 pack |
| P1-02 | Markdown registry、priority/trust、strict parser | duplicate/unknown/version/alias/symlink/size、untrusted 无执行 |
| P1-03 | model/tools/skills/extensions resolve immutable snapshot；唯一工具 schema 与 reuse DTO | 缺资源拒绝，新增角色不改 TS；零工具、无 ambient/fallback；F35/F45 契约切片 |
| P1-04 | settings/doctor/migration dry-run | 旧权限字段完整报告，配置不自动写 |

G1：P1-04 逐角色有效配置迁移、R0 最小 scout/reviewer 模板纳入 P1-03，全部 parser/property/resource tests、独立审查；canonical schema 冻结，无 catalog server。

### R0 — 隔离前台专用门禁

R0 解锁采用 G0-Core/R0（P0-01 版本与基线、P0-02 只读 SDK/工具隔离、P0-03 实际 pack 的一条前台路径）与 G0-Resources 的最小资源证据（P0-07 scout/reviewer）。允许单独执行 P1 只读定义、权限与资源切片，以相同解析器、schema 和策略验收 F01–F04 的适用用例；完整 G1 仍按上节验收。R0 再验 P2-01–04 的本地准入/只读执行/结果/等待切片、P4-03 的基础 card/前台更新切片（P0-06 对应 PTY 探针）、P5-02 最小 scout/reviewer。使用没有写/Bash/受信第三方扩展的角色，验证 F05 只读并行、F07 前台停止与清理、F12/F13 结果和 usage、F15/F16 卡片。隔离 pack 用独立 agentDir 运行；发布记录逐项列明 R0 证据。Detached/Control、G2/G3 和完整 SDD 探针用于后续生产阶段；凡两条生产组合均失败，仍可按此路径验证可用的原生前台 R0。若前台只读安全、取消或 pack 未证，R0 保持 blocked。

### P2 — Shared Executor / Dispatch（G1 + G0-Core/Detached/Control）

| ID | 实施 | 验收 |
|---|---|---|
| P2-01 | admission/identity/claim/store、scheduler、状态 reducer；显式复用原子提交 | atomic batch、dedup、capacity/workspace、故障无重复 spawn；F42/F43 |
| P2-02 | shared SDK executor、选定 transport、真实 ready/events/results | 单/并行、前后台行为等价、fresh、隔离、compaction |
| P2-03 | result/usage/semantic events、terminal commit | 权威 final，partial/unknown usage、磁盘故障不误报成功 |
| P2-04 | basic wait/cancel API/tool adapter、批量结果顺序 | parent abort、background handle、wait 不取消后台、单终态、F44 |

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

P4-01 原生 write/edit + 已批准 worktree/lease，真实 bytes 与冲突测试；P4-02 Gate 显式 loader/版本/source/guard、R2/R3/进程清理，必要最小 Gate 仓改动先独立审查 pack；P4-03 pi-ui card/HUD/Inspector 与 R1a/R1b live cancel/steer/resume，实际 PTY、宽度/ANSI、断线；P4-04 pi-tool-ui 可选纯 renderer、TODO/Prompt/Hashline/Compressor（实际安装组合）、混合 pi-ui 版本；P4-05 公共 API 全控制方法和真实第二扩展、scope/epoch。G4-Write/Bash/UI/API 分别记录：危险 spawn=0、无裸 Bash、原 UI/执行不退化、无跨 Session TODO 写、可实时管理后台。失败不以 R0 替代 R1。

### P5 — 工程 Skills 与 Agent Templates（G1，验收需 G3/G4）

P5-01 现有 Superpowers 资源许可/依赖/移除 bootstrap；P5-02 §9 模板/迁移角色和 review schema；P5-03 主 Agent brainstorming、plan、developer TDD、独立 fresh reviewer、修复复审实际任务。确定性 provider 证明运行契约，不证明模型质量；真实模型配对须授权。P5-04 §10.2 SDD/chain 迁移，交付受信工作树入口、结构化判定、节点记录及受信 requestId 对账查询，验证 F36/F42–F45；G5：无需上游 runtime/全局引导，用户常用工程场景实际通过，未执行 reviewer 不算 pass。

### P6 — 可靠性、性能、迁移（所有适用 G0–G5）

P6-01 §12 全矩阵及独立安全 Reviewer；P6-02 双上游配对、长任务、泄漏、性能/usage；P6-03 typecheck/test/lint/import boundaries/pack clean install，真实入口、peer、resources，不依赖上游/第二 SDK；P6-04 用户隔离试用、迁移/回滚（未确认 cleanup 不切换）；P6-05 README/CHANGELOG/schema/compatibility/status/evidence/最终独立 Reviewer。G6：全部 R1 核心、R1a/R1b、F35–F45、SDD/chain 和实际用户清单通过，零容忍无缺陷，性能取舍有批准，用户明确签收才移除旧包。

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
| F27 | IPC split/coalesce/oversize/malformed、慢客户端、断线 gap | bounded buffer、snapshot sync；大预览与含转义字符的近上限结果均可重连，终态分片校验后精确取回；坏 hash 断连，缺少必需模式报 PROTOCOL_MISMATCH；无重复执行 |
| F28 | 已成功 follow-up、失败/取消 resume、未配对 tool、权限变化 | 原生历史真实继续，新 attempt、旧结果不变；不安全拒绝 |
| F29 | steer 重复 ID、冲突、SDK 入队前后 crash、迟到控制 | receipt 真实，unknown 不自动重发；旧 attempt 不控制新 |
| F30 | terminal result/manifest commit 间 crash、ENOSPC、索引损坏 | 原生历史保留、可对账，不误报成功、不重复准入 |
| F31 | 300+ request、历史分页、超限 control、重复终态通知 | 不丢幂等记录、不因历史满拒绝正常新 run；cancel/terminal 保留 |
| F32 | 后台 worktree 与父同时工作、未知副作用与重启 | 不自动合并/清理；冲突锁跨重启保留 |
| F33 | 多小时运行、provider retry/compaction、断线恢复 | 不因全程默认 timeout 结束，真实 usage/状态/控制可用 |
| F34 | 双后端行为 A/B（混合时）、统一 detached 等价（选定时） | 原生工具、配置、策略、消息、结果语义一致 |

| F35 | 10 overrides + 7 文件、三项 inherit*、modelScope、旧实际有效配置 | 逐角色对比；缺字段阻断；允许/越界模型、scope 缺省/空列表、继承/恢复限制；无权限扩大、无无意上下文退化 |
| F36a | 真实两阶段 SDD/chain 与修复复审 | 主会话可继续；异步实施、父核验、审查包与产物交付、并行逆序下 spec/quality 槽位正确；新轮次独立 fresh review；无旧 runtime 依赖 |
| F36b | 受信 schema 注入、非法输入及非法报告 | 原始模型传 outputSchema 拒绝；固定 schema 缺失或与角色不匹配时零准入；非法报告阻断推进 |
| F36c | 准入提交后、handle 回写前杀调用方 | 重启按 requestId 找回原 handle，活任务续等、同轮成功节点复用、写任务只准入一次 |
| F36d | 取消与失败阻断 | 取消、失败和结果不可用均不推进后续节点；终态由已提交结果判定 |
| F37 | 两 owner 交叉 batch、同 owner 并发、锁 timeout、commit 前后 crash | 跨 owner 拒绝，单提交点、零部分准入、无死锁、索引重建 |
| F38 | snapshot 可选、gap/watermark、wait unavailable/timeout/cancel、状态边与 thinking | 不伪造终态、不释放未知 lease、请求/实际 thinking 可核对 |
| F39 | UUIDv5 golden vectors、同工具跨重启/分支/父 entry/批索引、相同 key 不同摘要 | 同逻辑调用同 key，独立调用不碰撞；冲突拒绝，不重复 spawn |
| F40 | R1a 后台 live control/R1b 前台 live output+Esc，实际快捷键/焦点 | 各自 PTY 证据，不以后台代替前台；不假装历史为实时 |
| F41 | Gate child headless、工具 pre-dispatch/间接调用 canary | 无交互命令可用、无挂起请求/定时器、危险 spawn=0，父 Gate 不退化 |
| F42 | 成功子运行复用、父新 assistant entry、重启、复用提交前后 crash | 新 request 与原 run/attempt 关联正确；零新 prompt/spawn/工具副作用；原结果/usage 不重复计量 |
| F43 | 模型直接传 reuseFrom/correlation、篡改交付绑定或节点记录，以及跨 owner、任务/关联/权限/schema/工作区或产物改变、源结果未知/缺失、复用链 | 模型字段在 schema 层拒绝，含 deliveryId、批内项和兼容 action；节点证据变更拒绝恢复；无静默重派发；混合 batch 任一校验失败零准入 |
| F44 | parallel 逆序完成、失败/取消/失联、复用与新执行混合 | 每项索引稳定、槽位不丢、spec/quality verdict 不错配 |
| F45 | U02 action 冻结、唯一 schema、modelScope 与 requestedThinking 缺省/显式 | schema drift 拒绝；未知 action 不执行；实际模型/推理限制无放宽；缺省值不伪造用户请求 |

### 12.2 比较协议（非实测目标）

A=当前 Pi + nicobailon/pi-subagents + 实际 UI 生态；B=候选同 Pi/生态；C=OMP 独立宿主；D=原生 Pi + 同生态但无 subagent 用于空闲差值。冻结各确切版本、硬件、模型/认证、任务、权限、资源、工作区和测试脚本；OMP 无法相同 SDK，单独注明 host/provider 差异。正常核心场景各≥30 次，关键故障各≥20 次（detached launch/kill/reconnect、取消、恢复等），100 次串行、2/4 并发、至少一次多小时有真实活动的长运行；离线 deterministic provider 可模拟长流式/compaction，另做真实日常任务配对（付费须授权）。场景分别统计成功/失败、timeout、error category、actual spawn count、重复副作用、cleanup、ready、RSS/heap、request/usage。随机交替、同样本与配置；不可把不共有能力混进平均值。原始记录、失败样本保留。候选任一可重复新增可靠性失败即阻断，修复后重测全部相关场景；上游已有缺陷不成为候选放行理由。样本不证明统计意义上普遍等价；必须由实际使用者签收。

| 指标 | 端点与采样口径 | 初始预算（非验收阈值） |
|---|---|---|
| Cold start | 外部 monotonic 从父进程 spawn 至真实 PTY editor 可接受并响应无害输入；不发模型；B-D paired delta | median +50ms |
| Idle RSS | 同一启动完成后静置 10s，父进程 RSS（MiB=bytes/2^20），无子 agent；连续 5s 每秒采样取 median | B-D +15MiB |
| Runner boot | host 发 spawn 前至认证 IPC hello 完成，包含 OS 进程启动 | 单列 |
| Session ready | child 开始 createAgentSession 前至 bind/工具及策略校验结束 | 单列 |
| End-to-end ready | dispatch 准入完成至 host 收到 ready；foreground 使用同义内部事件；队列等待单列；不含 provider 请求 | P95 2s、median A 同场景 1.25x 为初始参考 |
| First request/token | ready→首 provider 请求实际发出；请求→首输出 | 分开报告，不混入 ready |
| Active RSS | 同一采样时刻父、每 runner、受支持 shell 后代 RSS，报告各值及 RSS sum（共享页可能重复计数，非实际物理内存）；另报父相对 idle delta，1/2/4 并发 steady/peak | 采样后冻结实际内存预算 |
| Cleanup | confirmed 后 10s/60s 采样父 RSS、进程/FD/socket/listener/timer/lease 数；合法 transcript 增长单列 | 无残留受支持资源；内存趋势采样后冻结 |
| Render | 同 fixture、宽度/主题、冷/热 cache 分别记录单次 render P95 | card 2ms / 100 行 inspector 15ms |
| UI redraw | 活跃期间外部计数每秒合并刷新；terminal 即时，idle 无轮询 | ≤10Hz，待测 |
| Tokens | 同非委托 prompt/provider/tokenizer，对照 B-D 请求 schema；纯 UI 无调用 | 额外≤500 tokens 初始参考，纯 UI 0/0 |
| 长任务 | 无全程默认截止；显式 deadline、SDK timeout、stalled 诊断、取消 | 原有硬要求不降低 |

P0 冷启动≥20 对、ready≥30/物理路径、render≥100、RSS 同负载采样；随机交替，记录 OS cache 状态（新进程不冒充清空系统 cache）、版本、硬件、网络/模型、绝对值、配对差值、median/P95（nearest-rank）、失败样本及原始 CSV/JSON。A/C/D 先采集，B 仅最小原生 probe；P0-F 由用户与 Reviewer 冻结每项可验收数字、测量脚本、端点与允许偏差，写 `performance-budget.json` 后才进行正式候选比较；没有阈值不得 G6。不能为候选失败临时放宽指标；需要调整须新 ADR、重新跑对应基线和用户批准。空闲开销不包含 detached 启动，绝不混为同一指标。性能可合理牺牲换故障隔离，但必须实测；禁止裸 Agent Core RSS 替代等价 Session。所有可靠性零容忍保持不变，禁止自动付费 benchmark。

### 12.3 零容忍与实际替代签收

未授权执行、重复派发造成重复写、跨 Session/Agent/审批串扰、错误成功、声称 cleanup 后仍残留受支持进程、承诺持久化结果丢失、Resume 静默重放副作用、未知 usage/费用伪零，任一即阻断。不能靠总体通过率掩盖。基线 A 与 C 共同核心场景逐项比较；不共用场景列明，不降低用户实际使用要求。试用至少覆盖日常 scout/developer/TDD/reviewer、并行、后台同时主任务、stop/steer、崩溃恢复、真实 UI；同一写任务不同时在生产执行。未获得真实模型/试用证据只可宣称技术测试，不能签收完整替代。最终独立 Reviewer 按 B01–B08、M01–M09 与 F01–F45 逐项核对。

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

### 13.2 v1.1 本机复审关闭矩阵

| ID | 契约处置 | 实施与关闭证据 |
|---|---|---|
| A1 | §0.1/10.2/14 SDD 与 chain 必需 | P0-A、P5-04、F36、G5/G6 |
| A2 | 文首取代表、原始文件归档与 hash | P0-01 实际 git commit/历史路径核对 |
| A3 | §3/9 现有 Skill 单来源，R0 reviewer 无缺失依赖 | P1-03/P5-02、F04、G1/G5 |
| B1 | ADR-000 三路线、止损、scope freeze | P0-A/F 用户签收 |
| B2 | §1.3 S/L/R、exports 快照 | P0-01、G0-Core |
| B3 | §3/10.1 逐角色继承与 modelScope | P1-04、F35、G1/G6 |
| B4 | §4/8/10 五项 DTO、状态、wait、thinking、UUID | P2-01/03、P3-03、F38/F39、G2/G3 |
| B5 | §8.1/8.2 单 owner、事务锁顺序、整批提交 | P0-04、P2-01、F37、G0/G2 |
| B6 | §12.2 端点、采样、RSS、冻结预算 | P0-08、P6-02、G6 |
| B7 | §0.1/7 R1a/R1b 独立强制 | P0-06、P4-03、F40、G4/G6 |
| C1 | §1.3 固定 Gate 安全报告链接 | P0-01 |
| C2 | §6.1 pre-dispatch 明确结论 | P0-02、F02/F41 |
| C3 | §6.2 headless Gate 无交互挂起 | P0-05、F41 |
| C4 | §10 三种 follow-up 命名映射 | P2/P3、F28 |
| C5 | §0.1 R0 task/gate 映射 | G1/G2 切片、F04/F15/F16 |
| C6 | §11 用户决策集中表 | P0-A/F、decisions.md |
| C7 | §11 P0-A–F 顺序、预算、停止条件 | P0 evidence、独立 Reviewer |

所有项当前为 **契约已修订，实机/仓库验证待执行**；A2 未实际提交、A1 尚未读取本机完整 SDD、B3 未获得实际十角色值、后端/权限/预算未冻结，均不能标为通过。G6 必须逐项关闭，安全与核心功能不可通过签收豁免。

### 13.3 Definition of Done

- [ ] G0 ADR 选定生产后端，真实 macOS 安装 SDK/认证/IPC/锁/清理/恢复证据齐全；无私有 SDK、无自研 Agent Core。
- [ ] R1 全核心与实际使用清单逐项通过，后台/reattach/resume/follow-up/steer/SDD 成功结果复用不缺失；非核心缺失经用户明确接受。
- [ ] 精确 Agent/Tools/Skills/Extensions/Model 配置、原生 compaction、结构化结果、Usage、公开 API 均真实验收。
- [ ] durable 单写者/幂等/控制租约/工作区 lease/退出与未知副作用处理通过，零容忍缺陷为零。
- [ ] Gate source、危险拒绝、普通 Bash 取消/后代清理，R2/R3 的实际支持边界有审查；不绕过父策略。
- [ ] 实时后台控制 UI、前台更新/Esc、pi-ui/tool-ui/TODO/Prompt 组合回归；无假事件/跨 Session 更新。
- [ ] F01–F45、双上游对照、长任务、资源/性能、实际日常试用、独立 Reviewer 与用户签收均有证据。
- [ ] 实际 pack 干净安装、迁移/回滚，旧包无生产依赖，许可证/文档齐全；未关闭阻断或档位相关高风险为零。

`docs/implementation-status.md`: taskId | pending/running/blocked/passed | owner | baseline commit | implementation commit | evidence | actual test results | reviewer identity/verdict | limitation | next action。所有阶段 evidence 不得先写 pass；SDK/权限/接口/版本变更重开对应 gate。原 Gate 父审批缺陷单独追踪，不以子代理成功掩盖。

### 13.4 v1.2 本机复审 N1–N9 关闭矩阵

| ID | 契约处置 | 实施/关闭证据 |
|---|---|---|
| N1 | §4.5.1/8.1/10.2 显式成功结果复用、旧字段映射 | P0-A/E、P2-01、P5-04、F36/F42/F43 |
| N2 | §10 唯一 tool-schema.ts 与 U02 action 冻结 | P0-F、P1-03、F45 |
| N3 | §4.1/10 批量请求顺序与固定槽位 | P2-04、F36/F44 |
| N4 | §11 按 probe 分配预算，子门禁差异化总额 | P0-A 用户确认及实际投入记录 |
| N5 | §3.2/3.3 modelScope canonical 落点 | P0-A/B、P1-04、F35/F45 |
| N6 | §4.1/4.2 requested/resolved/effective thinking 分离 | F38/F45 |
| N7 | §4.2 availability 不参与状态边 | F07/F38 |
| N8 | §0.2/U01 并行评估、用户选型 | ADR-000、P0-A/F |
| N9 | 文首真实归档与 absent 回退 | P0-01 文件/hash/commit 或缺失登记 |

九项均为文档契约处置，实施/运行验证 pending；本轮未直接读取用户本机 SDD 脚本或实际 modelScope 值。P0-A 可开始，P1 冻结前必须核实 N1/N2/N3/N5。没有新增通用 Workflow、自动恢复引擎或结果缓存服务；reuse 只复用明确引用的已完成子运行，使用已有 admission/store。

### 13.5 本机对照审阅修订

| 发现 | 契约与关闭证据 |
|---|---|
| SDD 后台写工作树、产物交付 | §4.3/§10.2，U02、P0-E、P5-04、F36 |
| SDD 结构化结果入口 | §4.1/§10/§10.2，P1-03、F36/F45 |
| SDD 准入后断点恢复 | §8.1/§10.2，受信 requestId 对账、P5-04、F36/F42 |
| 超限同步帧和终态查询 | §8.3，有界分片、F27 |
| R0 独立解锁与验收 | §0.1/§11，隔离 pack、只读执行和基础 card |
| 归档路径与 Git 忽略规则 | 文首、P0-01，逐份核对原件、hash 和实际 commit |

2026-11-27 在 dotfiles 根目录运行 `node --test pi/.pi/agent/skills/subagent-driven-development/tests/workflow.test.mjs`，14 pass / 0 fail。命令及输出摘要见 [本机复审证据](evidence/v1.3-local-review-2026-11-27.md)。F36 为验收组，F36a–F36d 分别判定且全部通过才关闭。候选的 SDK、IPC、工作树、崩溃恢复和 PTY 仍待实测。

## 14. 未来扩展边界

现有 SDD/chain 按 §10.2 完成行为迁移，属于当前兼容层，不是未来 Workflow Engine。未来 Workflow 只依赖 canonical schema 与公开 Runtime API/Run events/correlation，自己拥有流程、审批、质量门禁、重试和恢复策略。Studio 编辑 Markdown/canonical DTO，配置只影响后续运行；不建设 graph schema 或 UI 服务。Fork context/MCP/nested/auto-wake 等仅按实际迁移需要提升，其余独立立项；无自动恢复、Mission/Goal。不得为未来创建未使用的通用抽象。

## 15. 实施 Agent 启动指令

本文件是 v1.3 唯一候选实施基线；v1.0/v1.1/v1.2 与审计仅用于追溯，不并行执行相冲突的旧规范。先执行 P0-A 的归档、清点与 ADR，不修改生产、不自动付费、不卸载旧上游。锁版本并完成真实最小 SDK/Detached/Resume/Steer/IPC/身份/Gate/PTY 探针和 A/C/D 基线；输出可复现命令与原始脱敏证据、选型 ADR、独立 Reviewer。G0 未通过不得开发依赖其假设的完整 runtime；隔离前台 R0 按 §11 专用门禁解锁；失败保留上游，不降级核心、不静默 fallback、不重写工具。按 P1–P6 TDD + 独立 reviewer 实施，每阶段合并后回归。配套仓仅最小公共接口改动，独立 pack/review 后锁定；用户决定真实付费测试和生产替换。候选无法达到共同核心可靠性就不宣布重构成功。
