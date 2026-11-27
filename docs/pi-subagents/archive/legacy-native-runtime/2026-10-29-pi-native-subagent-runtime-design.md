# Pi 原生 Subagent Runtime 设计规格

日期：2026-10-29。版本：统一审阅稿。状态：待批准；本文件是唯一目标规格，已合并并删除原 v1.1/v1.2/v1.3 的规范性分支，历史变更通过版本记录追溯。规格批准仅允许规划；配套计划批准后才可开展其中授权的工作。

## 1. 目标与原则

构建统一、标准、稳定、高性能、简洁的 Pi SDK Subagent Runtime，完全替换 pi-subagents。允许整体重构现有 Workflow、角色、配置与测试；兼容旧接口不能降低要求。保留安全及业务不变量，不要求保留旧 API、文案、状态字段、文件布局和四波脚本。

Runtime 只负责独立子会话执行、身份、预算、取消、状态、结果及终态证据；Workflow 负责授权、任务依赖、并发准入、Lane、快照、验证、Gate、集成、发布、对账与资源释放。workflow-mode 持有唯一 gate/writer 业务状态，Runtime 持有唯一执行状态，两者按 run 引用关联。

不实现团队群聊、递归委派、Fork、持久 Worker、Advisor、自动模型回退、通用 Workflow DSL、第二套 Git/资源系统或独立 npm 包。禁止永久兼容 facade、协议翻译、旧路径/文案解析和双写状态；必要迁移辅助只在独立旧环境运行，最终退出生产路径。

## 2. 已核对现状与迁移边界

production-resource.mjs 使用 runs.run/runs.host 驱动四波、每波两槽，末尾 review→publish→release；需把编排执行迁回 Workflow 自身，不能只换 Runner。native-launcher.mjs 依赖旧 asyncDir/resultPath/results[0]，这些格式须删除；沙箱、凭据隔离和 parent-only 回执原则保留。spawn-worker.mjs 的 PID 复用保护存在已声明限制，不可直接认定充分。

workflow-mode/index.ts 耦合 customType、artifact 文件名、工具名/action、错误文案、active_subagents 五类上游细节，需按统一事件重写全部消费者。dependency-boundary.mjs 固定 npm:pi-subagents@0.83.0；最终替换为可信宿主 SDK/Runner 来源校验。

当前六个 override 中 DeepSeek 仅 worker、production-worker、production-reviewer；reviewer 为 gpt-6-luna，evidence-auditor 为 grok-4.7，oracle 为 gpt-6.1-sol；tester 仅归档存在。这是对照配置事实，不是目标模型决策，也不证明 provider 可用。

## 3. 上游研究与性能依据


本方案必须以源码研究作为实施前置条件，禁止仅根据 README 重造运行时。研究日期为 2026-10-29；当前网页观察尚未绑定 commit，以下均为待固定源码版本后深入核查的依据，不是已经验证的兼容性保证。

| 项目与来源 | 已观察机制 | 本项目取舍与待核查项 |
| --- | --- | --- |
| [OMP executor.ts](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/task/executor.ts) | 执行器采用进程内会话；可见输出 validator、预算配置、生命周期与晚到清理模块接入 | 借鉴结果协议与资源管理，逐函数追踪取消和清理；独立 Runner 仍按本项目沙箱要求决定，不能声称进程隔离天然更快 |
| [pi-subagents README](https://github.com/nicobailon/pi-subagents/blob/main/README.md) | 前台进程内 Session，后台独立 Runner；后台复用宿主 SDK；按模型能力选择工具激活策略 | 学习 SDK 定位、后台启动与结果回传；检查固定 0.83.0 与研究版本差异；内部 API 可避免向父模型暴露全量工具 Schema |
| [AgwaB/pi-subagent](https://github.com/AgwaB/pi-subagent) | 项目文档声明 run/attempt 分离、durable launch barrier、宿主 SDK 和进程出生身份辅助程序 | 作为轻量候选深入审计；重点验证启动崩溃窗口、PID 复用和对外 API，不复制其 worktree/调度层 |
| [LukasParke/pi-subagent](https://github.com/LukasParke/pi-subagent) | 文档声明预算收尾、stall watchdog 与成本账本 | 作为预算耗尽与卡死处理的候选；实现有效性、额外复杂度和许可证均待源码评估 |

每项采用机制必须在研究报告记录 commit SHA、源码路径/符号、相关测试、许可证、已知问题及本项目采用/拒绝原因。不能用流行度或项目自述证明性能优越；复用代码须保留许可证和来源。

性能目标以同硬件、同 Pi/模型版本、相同任务上下文及隔离条件的实测建立：分开记录 Runtime 空载启动/Ready 延迟、端到端耗时、首事件延迟、取消至写者退出延迟、RSS 峰值、持久化字节、父/子输入输出 Token 与缓存命中。报告样本量、冷/热启动及 p50/p95，不把模型延迟算作 Runtime 优化成果。预算控制须覆盖时间、Token/成本和输出体积；Provider 不提供准确 Token 信息时明确为估算，不能承诺硬预算。

质量采用固定任务集，包含实现、只读探索、缺陷审查与故障恢复；比较独立验收通过率、审查误报/漏报、重试次数和证据完整率。性能改进不得以降低安全性、成功率或证据标准换取。基准分组严格按本文 A/B/C 合同；上游当前版本和社区候选仅在相同边界可比时加入。性能阈值须在基线采集后明确写入批准的验收表，不能在实现结束后挑选指标宣称成功。

优先优化受控配置/Schema 解析缓存、稳定上下文前缀、按需材料、事件批量写入和有界输出。关键启动/终态事件必须耐久写入，批量处理不得制造丢证据窗口。进程池、持久会话和共享可写缓存须由基准证明收益后另行设计，Fresh Context 与权限隔离必须持续满足。


## 4. 统一 API、协议与运行状态



```ts
interface Runtime {
  spawn(request: SpawnRequest): Promise<RunHandle>;
  inspect(runId: string): Promise<RunSnapshot>;
  events(runId: string, afterSeq?: number): AsyncIterable<RunEvent>;
  cancel(runId: string, reason: string): Promise<CancelReceipt>;
}
// inspect 返回已持久化 result/receipt 的引用，无需独立 result()。
// RunHandle 仅包含 runId、attempt、requestDigest、storeRef；不代表已开始执行。
```

spawn 的确认点是请求已持久化；调用者随后通过事件/inspect 等待 RUNNING 或终态。events 支持按序号重放；取消事件订阅只停止等待。相同 runId 和相同 requestDigest 返回同一 Handle，不启动第二个进程；同 runId 不同摘要返回 CONFLICT。attempt 由 Workflow 分配，每次重新执行必须获得新授权；Runtime 不自动重试模型或进程。

spawn 的外部输入不包含 Host 字段；以下 SpawnRequest 指 Host 解析并冻结后保存的完整耐久请求。SpawnRequest version=1，字段固定为 identity `{runId, deliveryId, taskId, attempt}`、agent `{role, model, thinking}`、Host 生成的 `roleConfigDigest`、execution `{laneId, cwd, deadlineAt, contextDigest, controlDigest, maxRequests}`、authorization `{grantId, generation}`、input `{taskPath, taskDigest, schemaId}`。不得携带 grant 签名密钥。deadlineAt 为绝对截止时间；运行时重启不重置预算。调用方的 model/thinking 仅是断言：Host 必须从批准的注册表快照解析实际值；断言与快照不一致返回 INVALID_REQUEST，快照未获授权返回 UNAUTHORIZED，均不得启动。无隐式 fallback。Host 根据该快照及全部引用闭包计算 roleConfigDigest，写入耐久请求并纳入 requestDigest；拒绝调用方提供/覆盖此 Host 字段。角色由已批准注册表确定；权限类别和角色 ID 分离。执行授权决定沙箱策略，角色名不编码部署方式。

Host 通过受信依赖注入接口验证 grant、Lane 所有权和沙箱准入；Runtime 不导入 workflow-mode/parallel-workflow 业务状态。权限是 mode ∩ role ∩ grant ∩ sandbox；只读角色默认不提供通用 bash。需要执行审查测试时通过 trusted validate helper 申请验证，不允许 reviewer 用 shell 获得写入能力。未知角色、模型、工具、Schema、引用路径、版本均拒绝，不静默回退。

### 冻结错误码

错误 envelope 为 `{code, launchDisposition, runId?, details}`，disposition 描述本次请求关联的启动事实，不从错误文案推断；启动过但已结束仍为 started。下表的多值仅允许依可靠证据选择一个值。新增/变更 code、disposition 或重试语义须修订规格并审阅。未知 code 按 unknown 阻断，不猜测同义码。

| code | 含义 | launchDisposition | 是否可重试 |
| --- | --- | --- | --- |
| INVALID_REQUEST | 字段、角色/模型断言或配置格式不符 | not_started | 修正输入后走正常授权，禁止原样自动重试 |
| UNAUTHORIZED | grant/配置/范围未获授权 | not_started | 新有效授权后再申请 |
| CONFLICT | runId 摘要冲突或幂等身份冲突 | not_started/started/unknown | inspect 原 run，禁止改 ID 绕过 |
| UNSUPPORTED_PLATFORM | 平台/锁/沙箱能力不满足 | not_started | 经验证并批准新环境后 |
| CONTRACT_MISSING | 准入合同 runtime-contract.json 或其批准依赖缺失/无效；性能合同缺失不产生本码、不阻断准入 | not_started | 安装有效批准准入合同及其依赖后 |
| CAPACITY_BLOCKED | 槽位或域不可用：capacity_exhausted / unknown_writer / lock_timeout，见 details.reason | not_started | lock_timeout 可有界短延迟重试同一未启动请求；capacity_exhausted 须等待安全释放并持锁刷新计数，unknown_writer 须对账解除阻断；不自动换域或重派 |
| PROTOCOL_ERROR | 消息/身份/序号/回执校验失败 | not_started/started/unknown | 对账；若曾启动禁止自动重派 |
| STORAGE_ERROR | 持久化或索引不可安全读写 | not_started/started/unknown | 修复并对账；不自动重派 |
| EXECUTION_FAILED | 已证实运行失败且受控写者已终止 | started | Workflow 新授权新尝试；不自动重试 |
| UNKNOWN | 启动/执行/终止事实不足 | unknown | 仅查询/对账，禁止重派 |

正常取消与完成是状态/回执结果，不新增错误码；超时若证实终止为 EXECUTION_FAILED，否则 UNKNOWN。明确未启动的同步拒绝无需创建运行终态；落盘启动意图后不能证实未启动则不得返回 not_started。

### 存储与协议

交付控制根下 `runtime/runs/<runId>/` 保存 parent-only request.json、identity.json、events.jsonl、snapshot.json、receipt.json；Runner 可写的 session、logs、result 放在该 Lane 独立 artifacts 根。模型不得写控制根或读取父端密钥。目录 0700、文件 0600；runId 只接受有界安全字符，所有引用以 realpath/普通文件校验防止符号链接逃逸。

控制根下 `runtime/index.jsonl` 是可信发现索引，由父端 Runtime client 持容量域锁及控制根 owner 锁追加；父 Pi 的模型/workflow-mode 业务逻辑只读，不直接改索引，Runner 不可访问。每条包含 version、索引序号、runId、requestDigest、Supervisor socket 定位记录相对路径、nonce 摘要及登记/注销类型；定位记录解析受控短路径映射，不由通知携带路径。明文握手材料只存于 Host 私有身份记录。索引不是执行状态权威，状态以各 run 的耐久事件/receipt 为准。先登记并耐久化，再启动 Supervisor；socket 尚未就绪时保留 STARTING/UNKNOWN，不能视为空运行。

父 Pi 重启后从可信 execution-root 清单定位控制根，读取 index，再核验身份记录和 socket，通过每 run 持久 afterSeq 重放事件并幂等更新 gate。execution-root 清单由 Host 在已有 Workflow 持久任务目录登记，不通过模型消息或扫描任意目录猜测；Supervisor 不直接写索引。Host 崩溃/索引中段损坏须对账已登记控制根下 owned run 记录，不自动重派；尾部截断规则与 journal 相同。

索引压缩由父端 Runtime client 在同一锁内负责：达到 8 MiB 或 10000 条时压缩，保留全部未完成/UNKNOWN 记录及最近 30 天注销记录；旧注销记录移入只读审计归档，V1 不自动删除归档。generation、全局 seq 和压缩检查点耐久保存；原子切换失败可从上一完整 generation 恢复，不能半途截断当前文件。普通启动按 generation + checkpoint 分页读取（每页最多 256 条、1 MiB），有界内存且全部未完成记录均须检查；无权读取完毕时阻止准入，不能只读前一页。游标落后压缩边界时重建当前索引视图并从各 run journal 重放，不把缺索引记录等同无活跃进程。归档只在显式审计/恢复时读取，注销不得提前于槽位安全释放。

创建使用独占锁/排他创建；请求落盘并 fsync 后才启动。状态更新采用临时文件→fsync→rename→目录 fsync；平台不支持所需持久语义时明确记录限制并拒绝宣称崩溃耐久。journal 为恢复依据，snapshot 为缓存；不一致时重放，尾部不完整行可丢弃，序号断裂/中段损坏进入 UNKNOWN。

可信 Supervisor 必须在父 Pi 退出后仍能维持监控，拥有 Host 级日志与进程观察权；其下才是受沙箱约束的 Runner。监督进程不执行模型提供的命令。若平台不支持持续可信监督，父退出后只能保留 UNKNOWN，不能承诺“自动重新连接活跃 Runner”。这是部署能力要求，不能只用 stdout pipe 提供重连。

Runner→Supervisor 使用版本化 JSONL/IPC，协议 stdout 与 stderr 日志分离。消息含 version/runId/attempt/launchNonce/seq/type/payload；身份字段必须与 Supervisor 持有的启动记录一致。Runner 序号与持久 Host 事件序号分开，Runner 无权发可信 terminal。消息上限 256 KiB、模型最终 JSON 上限 1 MiB、给父模型摘要上限 16 KiB；完整日志流式写文件，不在内存无限拼接。超限拒绝当前消息并有界终止运行；进度事件可以合并，ready/result/取消/终态必须耐久保存。有界背压不得阻塞取消和 deadline 控制。

Host 事件包括 created/starting/ready/started/progress/usage/result_received/cancel_requested/terminal/unknown。结果只允许一次，未知字段/错误版本/身份不匹配/乱序均记协议错误并终止；终止证明不足则 UNKNOWN。usage 缺失为 null；成本估算必须携带估算标记和价格来源。

### 状态转换与恢复

| 起点 | 条件 | 目标 |
| --- | --- | --- |
| 无 | 请求验证并耐久创建 | CREATED |
| CREATED | 持久启动意图，准备启动 | STARTING |
| STARTING | OS 身份 + nonce 握手 + SDK ready 均验证 | RUNNING |
| RUNNING | Schema 有效结果、成功退出、无残留写者 | COMPLETED |
| CREATED/STARTING/RUNNING | 明确失败且证明无存活写者 | FAILED |
| 非终态 | 已接受取消且证明无存活写者 | CANCELLED |
| 任意执行阶段 | 进程、日志、身份或退出证据不充分 | UNKNOWN |
| UNKNOWN | 可信 Supervisor 记录/OS 事实经既有 Reconcile 核验 | 恢复活跃状态或确认终态 |

UNKNOWN 是阻断状态，既不是成功也不是可自动重试的失败。COMPLETED/FAILED/CANCELLED 不可逆；新增尝试使用新 runId。业务 blockers 不改变运行状态：合法 WorkerOutput 可以是 COMPLETED 且 blockers 非空，Workflow 必须阻止业务验收。Reviewer verdict=fail 也可以是运行 COMPLETED。

取消采用幂等请求→SDK abort→有限宽限→受控进程域强制终止→OS 身份/全部写者核验；V1 宽限 5 秒，终止后核验最多 5 秒。cancel 返回 `{requested, state, receiptRef, reason}`，超时不假报 cancelled。完成与取消并发以可信事件先后及最终证据确定；已有终态直接返回原回执。

启动意图写入后但进程句柄尚未落盘的崩溃窗口按 UNKNOWN 处理。进程出生身份、可重连监督记录和沙箱进程域共同约束 PID 复用；只看 argv/kill(pid,0)/pgid 空列表均不足。若无法证明 setsid/daemon 逃逸后仍可控，平台探针必须失败，禁止通过“杀掉同组”声称所有写者退出。

### 结果与证据合同

WorkerOutput 包含 summary、changedFiles、tests `{claimedPassed, notes}`、blockers；ReviewerOutput 包含 verdict 和 findings；ScoutOutput 包含 summary、references、risks。所有路径均需绑定本次 Lane，拒绝绝对外部路径/越界引用。固定 schemaId 对应可信内置 Schema，不加载模型或 Lane 提供的可执行 validator。COMPLETED 只代表运行正常结束，不代表工程通过。

执行回执分为 kind=supervisor、reconciledBy=supervisor 的原始回执，以及 kind=reconcile、reconciledBy=reconcile 的对账回执；前者仅 Supervisor 写 receipt.json，后者仅经授权的父端 Reconcile 路径写 reconcile-receipt.json，不覆盖原回执。两类均包含 version、backendId、runId/attempt、requestDigest、grantId/generation、laneId、context/control digest、roleConfigDigest、SDK/Runner 指纹、启动身份、退出码/信号、子进程域清空证明、结果摘要、最后事件序号、取消/预算原因、终态和时间。回执与产物均须重新校验所有者/摘要/当前 grant generation，不能因文件存在或 HMAC 存在就认定真实。trusted validate 的 Evidence Receipt 单独签发；runtime receipt 无权替代测试证据。两类签发者均必须从已验证的耐久请求原样回写 roleConfigDigest，Runner 不能声明或改写它；inspect 在回执不存在时返回请求中的该字段，缺回执本身不改变运行状态；仅在回执存在且字段不一致时判为协议/证据错误并进入 UNKNOWN。生产审计以该指纹绑定批准配置，A/B 同条件判定也只使用此字段的统一归一化定义，不另建一套 benchmark 指纹。


对账回执额外绑定原回执摘要（没有则 null）、证据引用/摘要、对账授权与主体、原因及 generation；签发域/签名标识与 supervisor 类别分离，消费方必须校验 kind 与签发者匹配。只能根据已有 OS/日志/产物事实签发：仅证明写者终止不能倒推 COMPLETED 或测试通过，无法重建执行结果时记 FAILED（interrupted），终止仍无法证明则保留 UNKNOWN。有效回执引用由持锁对账事务记录，禁止用“最新文件”猜优先级；已有有效终态不可被覆盖。

## 5. 角色、配置与批准边界

生产唯一配置路径为 `pi/.pi/agent/runtime-roles.json`；`roles.mjs` 仅解析/校验/冻结，不内置第二份模型表。`pi/.pi/agent/agents/` 只保存 prompt/描述，不承载 model/tools/skills/launcher 等权威执行元数据。注册表包含 model、thinking、tools、skills、context、promptRef、defaultReads、权限类别和受信 launcherPolicyId；项目配置不得提升权限，全部引用闭包纳入摘要。

按职责设计角色，优先合并 production 与普通 worker/reviewer，证据核查和决策咨询职责必须继续覆盖；角色 ID 可改变。合并后 AGENTS、delegation、README、工具说明及测试一次性改为批准的新 ID 和职责，缺少某个职责不能以改名或删除角色冒充验收通过。技能或 prompt 的不同不得被无参别名吞掉。

U1 必须产出 `docs/superpowers/reports/2026-10-29-pi-native-subagent-runtime-model-decision.md`，列出角色职责→候选模型/thinking/技能/工具、合并取舍、质量/成本依据、预期和风险、最终拟选配置与权限差异、Provider 实测结果。将最终表和指纹追加到本节及计划，并通过 workflow_mode review=request 请求修订规格审阅，批准后审阅更新计划；两者批准前不得进入 U2。不可用“等价模型”静默替换；探针失败须修订决策/注册表并重新审阅。

完整 coding 指实现、独立审查、证据核查、咨询、非并行派发与并行交付的职责覆盖。父会话提供原生派发工具，工具操作直接对应 spawn/inspect/events/cancel，名称及最终 Schema 在 U1 同批批准；不承诺旧 subagent/action 兼容。内部 API 和工具共用可信授权服务，不能仅靠 tool_call hook 防绕过。Plan 保留现有禁止派发策略；writing 委派不在本次范围。

## 6. Workflow 直接消费统一事件


workflow-mode 直接订阅统一 Runtime 契约，不增加协议翻译层。事件输入包含 backendId、session/branch、deliveryId、unit、target、角色、runId/attempt、requestDigest、grant generation、事件序号、artifact 引用和 receipt 引用。

- admitted 在启动前建立去重和 writer/checkpoint 记录；明确 prelaunch_rejected 才撤销未启动记录。
- started/unknown 更新原 run 状态；unknown、协议错误、通知缺失不能释放锁。
- trusted terminal 只释放执行锁；review 必须继续通过原始 artifact、目标指纹和 verdict 校验，运行结束不等于审查通过。
- review_completed 仅更新匹配 delivery/target 的 gate；迟到旧结果归档，不改变当前交付 gate。
- query/cancel/reconnect 保持可用且不冒充新派发；恢复从持久事件 afterSeq 接续，去重不得重复生成 gate。

新通知类型固定为 native-subagent-event/v1，载荷只允许 `{version: 1, runId}`，禁止状态、artifact 路径或其他权威字段；扩展载荷须重新审阅。它仅作为唤醒提示；权威数据通过可信 Host 重新读取，模型消息不能签发终态。活动提示从可信运行索引生成，不读取 active_subagents 文本决定锁；artifact 使用 receipt 绑定的 manifest 引用，不按文件名猜角色。错误返回 code/launchDisposition（not_started/started/unknown），替代中英文拒绝文案正则。


## 7. Supervisor 与平台


V1 支持经过探针验证的 macOS + /usr/bin/sandbox-exec + Node 环境；干净安装验收指同平台隔离配置。Linux/Windows 不静默降级，返回 UNSUPPORTED_PLATFORM，另行设计 adapter。

Host 明确定义为运行在各父 Pi 进程中的 Runtime library/client，不是独立常驻启动服务；每 run 的 Supervisor 是唯一新增长期后台进程；仅在下述获批锁实现中允许有界短命 helper，不形成锁服务。所有获批父会话共用批准的 canonical capacityDomainRoot，域内持久登记全部控制根/run/reservation。准入持 `capacityDomainRoot/domain.lock` 的 OS 自动释放式排他文件锁，再持对应控制根 owner 锁，固定按域→控制根顺序加锁；在锁内核验域登记、枚举未安全释放记录并耐久预留，再启动，不使用各父会话内存计数。锁 primitive/适配实现须由 U1 真实跨进程探针确定并写回批准契约；不可用 PID 文件、超时租约或删 stale 文件模拟锁。

锁实现的候选与后果固定如下：

- Native addon/小型原生绑定：在执行临界区的 Node 进程内持有 OS 锁，作为直接方案验证；须固定依赖/ABI/来源，干净安装覆盖目标架构的预编译或构建、失败拒绝和升级，成本纳入合同。不能假定 macOS 有 flock CLI 或 node:fs 暴露 flock。
- FD 继承短命 helper：优先探测。helper 在 Runner 沙箱外，仅用最小环境与精确锁路径/FD 白名单取得锁，再通过受控 exec/FD 继承交给执行临界区的 Node 事务进程；它不是把 FD “继承回”既有父 Pi。Node 运行唯一固定受信事务模块，helper 不写账本、不接收任意 shell/模型命令，事务完成后关闭锁 FD 并退出。helper→exec Node 是同一有界短命进程的两个执行阶段（exec 替换映像，保留 PID），不是必然并存的两个进程；若实际 launcher 还派生进程，整个短命进程组一并核验并计入 runtime-contract 的进程预算、准入上限检查及零泄漏枚举，不遗漏事务 Node，不冒充 Supervisor 槽位。事务 Node 与 helper 均使用相同最小环境，在 Runner 沙箱外运行，不读凭据、不继承 Runner 的沙箱/凭据，仅 Node 的固定事务模块获得必要控制文件权限。锁须贯穿整个事务；FD 不得泄漏到 Supervisor、Runner 或其他后代，helper 不得在仍有事务持有引用时显式 LOCK_UN。所有权继承/CLOEXEC、fork/exec、helper 退出、事务 Node 被杀、最后 FD 关闭及锁超时必须以目标 macOS 实测，不能把 Linux 语义当保证。不能证明时拒绝该候选，不回退“helper 持锁、父 Node 独立写”。共用同一事务操作集、Schema 与恢复逻辑，禁止第二份 ledger；幂等恢复补充互斥，不能替代互斥。解释器/原生 helper 及 Node 启动成本、安装依赖和零泄漏纳入合同，不假定系统自带 Python。
- 常驻锁服务：V1 排除，不以探针失败为由自动引入；若 addon/helper 均不能满足合同则停止并修订架构审阅。

FD 继承候选参考 [Apple flock(2) 手册](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/flock.2.html) 的共享锁引用说明；该归档手册不能代替当前平台生命周期探针。U1 对上述候选输出采用/拒绝证据，最终仅批准一种锁路径；运行时不自动降级到另一种。helper 启停/清理也计入资源预算和零泄漏，helper 不可用、被杀及父 client 中断必须验证临界事务不重叠。锁 primitive 不可得返回 UNSUPPORTED_PLATFORM；安装的批准锁依赖缺失返回 CONTRACT_MISSING。

容量域身份为 version、OS uid、批准的规范化部署命名空间计算的 domainId；命名空间覆盖同一用户共享机器资源/写域的部署，不含父 session、delivery、execution root 或 Pi 安装路径，避免不同安装拆分同域计数。受信用户配置登记唯一 canonical capacityDomainRoot，域 manifest 的一致性键固定为 domainId、UID、规范根路径、runtimeContractDigest 四项；另保存可增长的 registeredInstallations 集合，记录已登记 SDK/安装身份。经过批准来源校验的新安装在同一域锁内执行 add-only 幂等登记，这是正常操作，不属于漂移，不拆域/重置容量。漂移判定仅针对上述四个一致性键，不比较安装集合是否与某父会话本地快照完全相等；增删本地安装不得删除仍被活跃运行引用的登记。四项与批准配置不一致返回 CONTRACT_MISSING/not_started；manifest 损坏/不可读为 STORAGE_ERROR/not_started，相关活动 run 的事实另行对账。不得创建新命名空间绕过已占槽记录；部署迁移须显式批准并对账旧域。

获取域锁和控制根锁共用一次 5 秒截止时间；非阻塞尝试到期返回 CAPACITY_BLOCKED/not_started，details.reason=lock_timeout，包含域、锁类型及可核验的持锁事务/run 引用（没有可确认持有者则 unknown，不能捏造），附查询/修复指引。超时仅结束本次等待，不删除锁或回收槽位；已存在 run 不因查询等待超时改变状态。

进程崩溃时 OS 释放互斥锁，只允许其他 client 进入对账，不代表回收 reservation。新锁持有者按持久记录核验 Supervisor/全部写者与回执，未知仍计槽；槽位释放与下述终态证据链使用同一持锁事务。锁文件 inode 不靠删除重建回收，权限或锁能力不成立时拒绝准入。容量域配置必须一致，同域跨多个 execution root 不可各自独立计数。

每 run 一个 detached Node Supervisor（不是 launchd 常驻服务），由受信 Host 启动，进程脱离父 Pi 并将日志定向持久文件。控制根持有排他 owner 锁、OS 启动身份、launch nonce 与短路径 Unix socket 定位记录；socket 位于 0700 私有目录，不置于 Runner 可访问区域。握手验证协议、nonce、run/request 摘要及 OS 对端身份；不单凭 PID、socket 存在或心跳判活。socket 路径超平台限制则使用私有短路径映射，映射摘要记录在控制根。

Supervisor 无响应/被杀/重启窗口均按 UNKNOWN；PID 身份与持久日志须经 Reconcile 核验，禁止盲目抢锁或重启 Runner。重启 Supervisor 仅恢复观察已存在的执行，若缺少足够 OS 身份则保留 UNKNOWN，不重跑。系统重启后同样先对账。平台不能证明全部写者受控时保持禁止准入。


MaxConcurrentSupervisors 为独立安全硬上限，由父端 Runtime client 按上述共享域文件锁跨父会话排他计数，包含 STARTING、活跃和身份未对账的监督进程；不能因父 Pi 退出释放槽位。不得自动启动备用 Supervisor 绕过上限。具体数值在 U1 根据部署资源测量写入 runtime-contract.json 并随规格批准；未设置有效上限拒绝准入。槽位回收须同时满足三项：可信证据证明 Runner/全部写者及 Supervisor 已终止；已持久化有效 supervisor 回执或独立 kind=reconcile 对账回执；已完成持锁原子对账。UNKNOWN 不能靠超时、归档或删除锁释放。容量耗尽或未知写者阻断返回 CAPACITY_BLOCKED，details.reason 分别为 capacity_exhausted 或 unknown_writer；若未知写者已达到阻断条件则优先 unknown_writer，不得伪装成可短延迟重试的 lock_timeout，并附阻断 runId、原因、报告引用和查询/对账指引，不静默排队或失败。按第 9 节，证明不共享写域的独立执行环境可有独立容量域；域划分和上限必须预先批准，不得临时换域绕过阻断。

每 run detached Supervisor 是有限生命周期监督进程，不是会话池。benchmark 单独计量其创建/Ready/退出延迟、RSS、CPU、磁盘写入、socket/FD 数以及总进程数。终态耐久落盘和资源关闭后应退出；测量结束枚举受信安装指纹/OS 身份关联的进程，对账非终态及孤儿，不凭 argv 模糊匹配杀进程。孤儿或身份不明则阻止该域新增准入并告警，不假报清空。泄漏数必须为 0；退出时限与并发上限在测量前冻结。

## 8. A/B/C 基准合同

| 组 | Backend | 配置 | 可支持的结论 |
| --- | --- | --- | --- |
| A | legacy 0.83.0 | legacy 有效配置只读快照 | 迁移前基线 |
| B | Native | 与 A 等价的角色/模型/thinking/prompt/tools/skills/context/预算 | 仅 Runtime 机制差异 |
| C | Native | 已批准的目标角色与配置 | 整体质量/成本/性能，不可声称全来自 Runtime |

A/B 配置快照、旧 prompt/skills 内容、依赖版本、有效默认值、任务和上下文摘要在 U0 保存到只读实验材料，删除 agentOverrides 后仍可复现。B 的旧角色仅在隔离基准 harness 使用，不进入生产注册表或生产兼容层。bench harness 可通过显式 fixtureRegistry 参数加载经摘要核验的只读 fixture 注册表，这是唯一配置规则的实验例外；生产启动入口不接受该参数、生产模块不得导入 fixture 或实验解析入口。共用纯校验函数不授予生产可切换配置来源的能力。若某项旧行为不能等价，报告不可比维度，不把角色合并后的 C 当成 B。

roleConfigDigest 对归一化角色 ID、精确 provider/model/thinking、工具/技能及内容、prompt、context、策略计算；A/B 摘要一致才标同条件。三组分开报告成功率、审查误报/漏报、耗时、Token/成本、Supervisor/Runner 开销。标签来自预植入缺陷、独立测试或人工参考，不能由被评 reviewer 自评。相同模型可能共享盲点但不自动令测量无效；跨模型审查作为 C 的明确决策。

合同分为两份，禁止混用摘要：

- `pi/.pi/agent/runtime-contract.json`：批准的准入/能力策略，包括锁 primitive/依赖、容量域、socket 映射、MaxConcurrentSupervisors、取消/锁超时、执行/输出/资源硬上限等。规范化全文摘要为 runtimeContractDigest，唯一用于域 manifest 的合同一致性检查；修改须批准、持域锁对账未终态 run 并重新签发 manifest，不允许用新摘要强行释放旧槽位。run 绑定启动时批准的合同版本，不能热换权限。
- `docs/superpowers/reports/2026-10-29-pi-native-subagent-runtime-performance-contract.json`：A/B/C 数据集、样本/硬件/Provider/冷暖条件、p50/p95、允许回归、目标收益与测量方法，在 U1 基线后、优化前冻结。修订须说明依据并审阅，影响实验与交付质量判定，不参与运行准入摘要，不改域 manifest。质量合同缺失阻止性能验收，不能仅因此阻断合规 Runtime 准入。

执行预算/硬资源上限归 runtime-contract；性能目标预算为评估指标，若要改变实际执行上限须修改 runtime-contract 并批准。准确 usage 缺失则 null 或估算，不许以估算承诺硬成本上限。

## 9. 旧运行切换、UNKNOWN 与风险

按交付边界切换，旧环境停止新准入并收尾；不把旧协议 reader 带入新生产路径，不在同一交付跨 backend 重跑。旧 UNKNOWN 首次发现即形成证据报告并通知用户，24 小时仍未解决升级用户裁决，24 小时为升级期限而非自动释放期限。父端 Runtime client 持域锁/owner 锁，将首次发现、dueAt、lastNotifiedAt、原因、run/资源引用、证据摘要写入控制根 `runtime/blockers.json`，同时输出 `reports/blockers/<runId>.md`（路径相对该控制根，不在仓库文档目录）；裁决只能经用户显式批准入口提交，绑定 run/generation、裁决选项和用户授权记录，由同一 Runtime client 核验后持锁写入；该入口明确为用户直接操作的 TUI 审批/结构化表单，不注册为模型工具，也不允许模型以工具参数触发“自动同意”。界面从可信阻断清单读取 runId/generation、证据摘要和选项，展示后接收直接用户确认，生成一次性授权记录（confirmationId、runId、generation、选项、展示证据摘要、时间和 user-interaction 来源）。Runtime client 校验确认来源、一次性记录与当前 generation，按域→控制根顺序持锁写入裁决；过期、重放或证据变化须重新展示并确认。无可用人机通道时保持阻断并报告缺少的入口，不能退回模型文本批准。模型文本、普通工具参数或通知不能成为权威裁决。更新采用锁和原子写，状态持久化先于通知。workflow-mode 启动/重连及受控准入查询时读取阻断清单并检查 dueAt；在线 Host 也在期限到达时提醒，去重后记录通知时间。无人在线时不承诺准点通知，下次启动立即显示逾期裁决项；清单无需旧 Reader 才能读，旧证据只保留引用。

用户可选择继续调查、外部终止并重新核验、或停止恢复该交付并只读归档证据。归档只记录用户决定及 outstanding-writer 阻断标记，不等于确认终止；有未知写者仍禁止其资源清理/复用和冲突交付。只有可信证据证明全部写者终止且资源隔离边界成立才能解除相关阻断。独立、不共享写域的新环境可在完成隔离核验后准入，不必被无关旧 UNKNOWN 全局永久阻塞。

风险必须验证：锁 primitive 不可得或引入原生依赖/构建失败、helper 生命周期导致互斥失效；工具改名对外部 prompt/用户习惯的影响；角色合并后审查独立性；detached Supervisor 泄漏；测试复制漏文件导致静默少跑；旧 UNKNOWN 长期占用资源；SDK API/Provider 不兼容；进程逃逸与身份不可证明。对外部模板列迁移清单并给出新用法，不以长期兼容工具消除使用成本。

## 10. 验收与权威关系

1. 源码研究固定 OMP、pi-subagents 及社区候选 commit/符号/测试/许可证；未经核对的机制始终标待验证。
2. SDK、角色配置、fresh context、工具权限、进程身份与取消均有实际正负证据；未知状态不重派/发布/清理。
3. 所有执行 API 和工具通过同一授权，Workflow gate 使用统一事件，无旧文本/路径推断、无双写状态、无永久适配层。
4. 多波依赖、Lane 隔离、Gate/Evidence、Checkpoint、发布/恢复/release 的业务不变量保持；工具名称、事件、字段、布局、流程实现等可观测变化列入批准迁移表，不能用旧表象等价束缚重构。
5. 实现、独立审查、证据核查和咨询职责及非并行/并行路径全覆盖；角色合并后按职责任务与独立质量标签验收，规则和工具均引用新 ID。
6. A/B/C 分组、模型批准、准入与性能合同分离（仅改性能阈值不得触发域漂移；改准入须重批/对账/重签）、Supervisor 上限及零泄漏通过；锁 primitive 唯一路径获批且跨会话互斥/5 秒超时有证据；容量域四项一致、安装 add-only 登记不拆域及漂移拒绝通过；三类 CAPACITY_BLOCKED 原因与重试语义通过；用户裁决只经直接人机通道，无 UI 保持阻断；helper 如采用须证明共用唯一事务实现；用户 Git/WIP/未跟踪文件和后续编辑保护通过。
7. 同平台干净安装无 pi-subagents，完整 coding 职责链可运行；旧运行收尾/只读证据/阻断状态可审计，独立环境回退演练通过，无活跃旧协议依赖。

本规格经批准后替代 2026-10-27 设计/计划的旧执行后端、DSL 和角色接口条款；安全/证据/发布不变量继续适用。相关原文在实施中补 superseded 链接。当前不是实现或依赖删除的授权。
