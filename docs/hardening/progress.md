# 实施进展（H0 → H1）

按 `dotfiles/docs/pi-subagents/pi-subagents-reliability-task-ui-plan-v1.4.md` 执行。
本文件只记"已完成 / 进行中 / 下一步"，证据在 `docs/hardening/evidence/`。

## H0 基线冻结：完成

- 契约、兼容矩阵、红测、探针：见 `baseline.md`、`compatibility.md`、`task-contract.md`、`probes/h0/`。
- 唯一计划纠错：self-render 的 `outputPad` 由扩展负责（已回改计划 §7.5 / R04）。
- 待用户项：真实 TUI 截图证据、SDD 工作树授权方式、SDD Skill 迁移确认。

## H1-01 RunStore 单一权威：存储层完成，服务层待接

已完成：

| 项 | 交付 |
|---|---|
| 原子写/独占创建/目录 fsync/损坏隔离 | `src/storage/atomic.ts`（wx/0600、fsync、rename、目录 fsync、`DURABILITY_UNCERTAIN`、`writeOnceFile`、安全 ID/symlink 校验） |
| 每 attempt 原子记录为权威 | `src/storage/run-store.ts`：`runs/<runId>/attempts/<attemptId>/run.json` 为权威；`runs.json` 仅派生索引，写失败不影响事实 |
| 按 ref 查询与 attempt 列表 | `get(runId, attemptId)`、`getLatest(runId)`、`listAttempts(runId)`、`list()`（每 run 投影最新 attempt） |
| 损坏/不安全记录 | 隔离到 `subagents/quarantine/` + `corrupt` 报告；symlink/ID 越界拒绝，不静默丢历史 |
| 终态不可被陈旧快照覆盖 | `shouldKeepExisting`：终态优先、revision 单调 |
| 准入记录（write-once） | `src/storage/admission-store.ts`：单批成员 1..4、index 连续唯一、runId 唯一、goal 1024B、模式校验；同请求幂等返回原记录，异摘要 `ADMISSION_CONFLICT`；损坏隔离 |
| 写盘量收敛（H08） | `index.ts`：`onUpdate` 只在 state 变化时落盘；`onPersist` 强制落盘；`onSettled` 不再重复写 |

验收对应：

- T01（两进程各 50 条）+ T01（attempt 可查）+ T02（索引损坏重建、记录隔离、终态保护、路径安全）+ T03（准入 write-once/幂等/冲突/拒绝/隔离）全部为 `node:test` 真实文件断言。
- 全量：`bun run typecheck` 通过；`bun run test` **199 pass / 0 fail / 0 skipped**（原 187 + 新增 12）。

未完成（下一步）：

1. `SubagentService.create/createMany` 改为"先 durable admission 提交，再逐项 pump"；提交失败 → `PERSISTENCE_FAILED` 且模型/工具请求=0；批内部分启动失败保留槽位结果。
2. 父退出时未 claim 队列记 interrupted（与 H1-03 的 claim/lease 一起做）。
3. `restoreStoredRuns` 改为按 `runId+attemptId` 读取权威记录（当前仍走 `list()`，行为等价但未显式按 ref）。
4. H2 会把 `result.json` 采纳收紧为严格 schema + 所有权/nonce 校验（当前保持旧兼容行为以免破坏既有测试）。

## H1-02 精确身份与持久化幂等：身份层完成，服务接入待做

已完成：

| 项 | 交付 |
|---|---|
| UUIDv5 身份 | `src/runtime/identity.ts`：冻结 namespace、`deriveDelegationId/deriveRequestId/deriveControlId/deriveApiDelegationId`，name 为 canonical JSON 数组 |
| canonical JSON + 摘要 | `canonicalJson`（键排序、拒绝非有限数/循环/不支持类型）、`digestOf` = SHA-256 |
| 黄金向量 | `tests/unit/identity.test.ts`：向量由独立实现（Python `uuid.uuid5` + 紧凑 JSON）产生并固定 |
| 分支身份解析 | `src/integration/delegation.ts`：`resolveTaskOrigin` 逆序精确匹配 `name + toolCall.id`，用 `parentId` 作 origin（根用 `root`），不唯一/未持久化时 fail closed |
| 重放查证 | `AdmissionStore.findByRequest(requestId)`（从已提交 admission 重建，无新数据库） |

未完成（下一步）：

1. `tool execute` 接入 `resolveTaskOrigin` + `deriveRequestId`，首次提交 admission、重放返回原 receipt、异摘要 `CONFLICT`（依赖 H1-03 的 async admission）。
2. resolved digest（首次解析的 role/worktree/schema/model/skills）单独存放；请求摘要只含规范化请求语义。
3. Facade envelope id → `deriveApiDelegationId`；控制 commandId 稳定下发到 runner。
4. 单批固定顺序返回、旧 attempt 不可被新控制命中（需要 H1-03 attempt/epoch）。

全量：208 pass / 0 fail / 0 skipped。

## H1-03 容量/锁/回收 + H1-03a 离线维修：核心原语完成

已完成：

| 项 | 交付 |
|---|---|
| 进程间互斥 | `src/runtime/lock.ts`：硬链接独占创建（temp wx/0600 + fsync + linkSync + 目录 fsync），记录 PID/start/token；释放重读校验 token/inode；`EEXIST`=contention；`ENOTSUP/EXDEV`→`UNSUPPORTED_AGENT_DIR`；异步入口 10→100ms 退避、总 2s、AbortSignal、`RUNTIME_BUSY` |
| token 化容量 | `src/runtime/capacity.ts`：`reserve/claim/markUnknown/release(ref,token)/get/list`；释放必须 token 匹配；`reserved` 且 owner 已死且无 launch/claim 证据才回收；`claimed`/`unknown` 一律保留 |
| 服务接入 | 槽按 attemptRef+token 记账；从未启动或 cleanup confirmed 才释放，否则 `markUnknown` 保留；无槽时慢轮询（1s）不忙等 |
| 离线维修 | `src/runtime/repair.ts` + `src/repair-cli.ts`：dry-run 只读；apply 需 `--offline-confirm`，检测存活 writer/executor 即拒绝；stale 锁（owner 死/PID 复用）才移除；不可读锁需 `--force-unknown-lock`；先备份锁/槽/admission 到 `subagents/quarantine/repair-<ts>/`；只释放可证明未执行的槽，其余列 `remainingUnknown`；重复运行幂等 |
| 打包入口 | `package.json.bin.pi-subagents-repair` + build entry；`bundle/repair-cli.js` 带 node shebang 且可执行；tarball 内 `node package/bundle/repair-cli.js --dry-run` 实测可用 |

验收：T08（跨实例容量、token 释放、死亡 reserved 回收、有 launch 证据不回收）、T10（锁互斥、budget 内 `RUNTIME_BUSY`、外来锁不删除）、T64 本地子项（dry-run/apply 前提/备份/幂等/未知保留/CLI 退出码）全部为真实文件与真实子进程断言。
全量：**225 pass / 0 fail / 0 skipped**（一次并行下 real-runner-lease 偶发失败，单跑与连续两次全量均通过，记入 H2 复现清单）。

### 服务层准入（本次新增）

- `SubagentService.admitBatch(request, onCreate)`：先 `buildRun` 全部成员 → 一次性 `AdmissionStore.commit`（write-once）→ 成功后才建 job 入队并 pump。
  - 提交失败：抛 `PERSISTENCE_FAILED`（带 `causeCode`），**不建 job、不启动模型/工具**；批无部分 Handle。
  - 相同 `requestId`：返回已提交 admission，不重派；同 admissionId 异摘要 → `PERSISTENCE_FAILED(cause ADMISSION_CONFLICT)`。
  - 单项注册失败：该项记 `failed` 且不启动，其余成员照常。
  - 4 成员批在容量 2 下实测"先起 2、完成 1 再起 1"。
- 测试：`tests/unit/admission-service.test.ts`（6 项，含提交失败 model=0、重放不重派、冲突、排队、注册失败）。

未完成（下一步）：

1. `task` 工具/Facade/SDD 改为调用 `admitBatch` 并传入 `delegationId/requestId/requestDigest`（H2-04）；当前它们仍走 `create/createMany` 旧路径。
2. launch intent/manifest 与 reservation token 绑定、runner claim 同一 token（H2.4）。
3. 队列计数：已完成（`queuedCount` 注入 + `RunStore.countByState`，被拒准入不派发）；父退出未 claim → interrupted 仍待做。
4. `/subagents doctor` 只读诊断与维修命令提示：已完成（`formatRuntimeReport`，无 launch 目录时展示锁/槽/unknown/blocker 与 `pi-subagents-repair` 命令；不写文件）。

## H2-04 统一 Task 工具（模型入口）：已完成主体

| 项 | 交付 |
|---|---|
| 唯一 schema | `tool-schema.ts` 改为 8 action（无 `parallel`）、`additionalProperties:false`、tasks 1..4 且嵌套项封闭 |
| 执行前校验 | `validateTaskParams`：按 action 精确字段、goal 1024B、task/message 64KiB、批次文本 256KiB、nodeId 需 deliveryId、runId/attemptId 安全格式 |
| 稳定身份 | `run` 走 `resolveTaskOrigin`（未持久化 → `IDENTITY_UNAVAILABLE` fail closed）+ `deriveDelegationId/deriveRequestId` + `digestOf` |
| 准入先于派发 | 统一走 `admitBatch`；持久化失败 → `PERSISTENCE_FAILED` 且零派发；同 toolCall 重放不二次执行 |
| 收据 | `TaskReceipt`（delegationId/goal/mode/items[index,name,agentId,ref,outcome]）；前台按输入顺序等待并返回真实 terminal，后台返回 `admitted` |
| 精确控制 | `wait/cancel/steer/resume/follow_up` 必须带 `attemptId` 且与当前 attempt 匹配，否则 `attempt mismatch`；control receipt 带稳定 commandId 与 state |
| 策略前置 | 后台 mutating / 读写混批 → `WORKTREE_REQUIRED`（H2-02 完整策略仍待做） |
| 注册 | `index.ts` 只注册 `task`；Agent 列表命令改读 `task` 激活状态 |

测试：`tests/unit/{tool-schema,subagent-tool}.test.ts` 共 13 项（schema 拒旧 action、字节上限、重放不重派、mutating 拒绝、身份 fail closed、attempt 不匹配拒绝、resume 需 cleanup confirmed）。

未完成：

1. `facade`/SDD/`chain` 仍走 `create/createMany` 旧入口（H3）；`deliveryId` 目前只做格式与准入校验，未接 SDD 绑定。
2. 控制动作仍是 runId 级 job 查找 + 边界 attempt 校验；服务内部复合 key 化留 H2。
3. `status` 的 delegation 组查询与列表过滤仍为 session+branch 投影（未接 delegationRef）。

## H2-01 生命周期（部分完成）

| 项 | 交付 |
|---|---|
| prepare/start 拆分 | `SdkRunBackend.prepareInline` 只创建/绑定/校验 Session 并注册监听，**不发起模型请求**；`startInline` = prepare + run；测试证明 prepare 后 `callCount=0`、run 后 =1 |
| ready 早于首个模型请求 | runner 改为 prepare → 建 UDS → 写 identity/ready → 再 `run()`；ready 阶段的 cancel 用 `cancelRequested` latch，取消不丢失 |
| 拒绝静默回退 inline | background 但缺 runner/启动器 → `background execution is unavailable ... refusing to fall back to inline`，且 provider `callCount=0` |
| 去掉 24h 全程超时 | detached 结果等待改为"有结果即取 / runner 身份确证消失 → interrupted / 否则继续等"，观察层负责表达 unavailable |

已补（H2.4 部分）：

- 服务把 `reservation.token` 传入 `BackendInput` → manifest 持久化 `reservationToken`；runner 在 prepare 之前调用 `claimReservation`：
  - token 匹配 → 槽绑定 runner 的 pid/start（state=claimed）
  - token 不匹配/已撤销 → 写 `result.json {error:'reservation token rejected'}` 并退出，**零模型/工具副作用**
  - 旧 manifest 无 token → `skipped`（兼容旧运行）
- 测试：`tests/unit/reservation-claim.test.ts`（错误 token 不改槽、撤销后迟到 claim 拒绝、legacy skipped）。

未完成：

1. 父进程 spawn 前把 token 写入 launch intent（当前只在 manifest），以及 crash gap 的 durable 撤销路径。
2. 断线/无结果时的 `unavailable` DTO 贯通到服务与收据（当前仍用 error 字符串表达）。
3. 私有 dispatcher/spawn patch 例外仍需 `compatibility.md` 用户批准登记（H11 例外）。
4. 结果文件严格 schema + runId/attemptId/nonce 校验（`result.json`）。

## H2-02 统一工作区准入：服务层完成

| 项 | 交付 |
|---|---|
| 变更判定 | `isMutatingAgent`：写/执行工具或带未证明只读的扩展（不看 agent 名称） |
| 统一准入 | `assertWorkspacePolicy` 在 `create` 与 `admitBatch` 入口校验：后台变更、批内变更必须有独立 worktree；单条前台变更允许父 cwd；成员不得共享同一 worktree |
| worktree 校验 | 必须绝对路径、存在、目录、非 symlink（`UNSAFE_WORKTREE`），不可用 → `WORKTREE_REQUIRED` |
| resume/follow-up | 继承源的 `worktreePath/Lease/Root` 并重新校验；路径缺失即拒绝，不静默回退父 cwd；facade 同步继承 |
| 拒绝零派发 | 服务层策略拒绝发生在 buildRun/pump 之前（测试断言 `starts=[]`、`service.list()=[]`） |

测试：`tests/unit/workspace-policy.test.ts`（5 项）+ `subagent-tool` 的 resume/follow-up 继承用例。全量 244 pass。

未完成：

1. canonical workspace reservation（Runtime 侧使用租约）尚未独立于 WorktreeManager lease；当前复用 `worktreePath/lease/root` 字段。
2. 真实 git root/common-dir 与脏文件证据核对仍在 Facade/WorktreeManager 侧，未在服务层复算。
3. `spawnMany` 未接入 worktree 分配（只允许只读批）。

## H2-03 工具/模型/Gate 隔离：主体完成

| 项 | 交付 |
|---|---|
| child 能力守卫 | `sdk-backend` 用 `DefaultResourceLoader({extensionFactories:[subagents-capability]})` 注册 `tool_call` 守卫：不在 allowlist 的工具一律 block |
| 精确集合核对 | `assertToolIsolation`：active 与 callable 都必须 ⊆ agent allowlist，多出即拒绝（bind 后、任何 prompt 之前） |
| 来源核对 | `assertToolSources`：active 工具来源必须是 `builtin:*` / `<inline:*>` / agent 声明的扩展路径，其它扩展注入即拒绝 |
| 集成证据 | 扩展注册 `sneaky` 工具时：模型调用被拦、`sneaky` 从未执行（canary 不存在）；能力策略单测覆盖 active/callable/来源 |
| Gate headless | Gate 仓库 `c9d6bc9`：`verdict.decision==='prompt'` 时若 `ctx.mode!=='tui' || !ctx.hasUI` 在 `gate.request` 前直接 deny（bash 与 user_bash 两处）；删除 `PI_SUBAGENT_CHILD` 判据并迁移 README/CHANGELOG/tests；Gate 130 tests 通过 |

未完成：

1. 模型/thinking 作用域收紧与 allowWrites/allowBash 字段映射（H0 已记录实际配置；实现待做）。
2. Agent 快照（resolved policy/skill/model/worktree 摘要）持久化到 admission 的 `resolvedDigest`。
3. Gate 新版本需 pack 后在 Subagents 组合中复验（H5 T63）。

## H3-01 Usage 归因与输出边界：完成（模型执行层）

| 项 | 交付 |
|---|---|
| 只归因本轮 | `captureMessageBaseline` + `messagesSince`（按消息对象身份 + 基线长度）：resume/compaction 都不会把历史算进本轮 |
| 统计语义 | `usageSince`：无新增 assistant → `unknown`（不补零）；全部可观察且无 error/length → `complete`；缺失/异常 → `partial` 且保留已观察值；`modelRequests` 只计本轮 assistant |
| 失败/取消 | `cancelled` 与 provider error 都带本轮已观察 usage，不丢证据 |
| 输出边界 | `finalAssistantSince` 只取本轮最后一条 assistant；无新增 assistant 或空文本 → 明确错误（不再报 succeeded）；`capOutput` 超过 64 KiB 显式截断并标注 |

测试：`tests/unit/usage-attribution.test.ts`（4 项：本轮/失败/compaction/截断）+ `sdk-backend` 的 resume 归因集成用例。全量 252 pass。

未完成：

1. Reuse 的 `modelRequests=0` 与历史用量仅经源引用（H3-02）。
2. `structured` 超限失败语义与 schema 严格性复核。
3. UI 侧 `context`/`cost` 指标（H4）仍按 unknown 降级。

## H3-02 结果复用收紧：核心完成

| 项 | 交付 |
|---|---|
| 精确源 | `service.reuse(source, owner, evidence)`：`attemptId` 必须等于源 attempt；owner/分支不匹配分别 `FORBIDDEN`/`NOT_REUSABLE` |
| 禁止链式 | 源自身带 `reusedFrom` → `NOT_REUSABLE`（只能复用原始成功尝试） |
| 摘要一致 | 调用方可传 `expectedTaskDigest/expectedSchemaDigest/expectedAgentDigest`，与源记录计算的摘要不符即拒绝 |
| 结果与证据 | 仍要求成功 + cleanup confirmed + 有 output/structured + worktree 证据合法 |
| 审计 | 新记录写 `reuseKey`（源 run/attempt + 三类摘要 + node 的稳定指纹），`modelRequests=0`，源记录不被修改 |
| Facade | `reuse` 参数支持 `attemptId` 并透传证据；`strictKeys` 同步 |

测试：`tests/unit/reuse.test.ts`（成功路径 + 11 种拒绝路径）。

未完成：

1. review 证据指纹（HEAD/status/diff/changed files）纳入 reuse 校验 → 与 H3-02a 的 `buildReviewPackage` 一起做。
2. `/subagents sdd reuse <deliveryId> <nodeId>` 与 SDD store 的 node/correlation 绑定。
3. chain 顺序与 fail→fix→fresh review 的真实 Skill 演练。

## H3-02a Git 证据采集：完成（采集层）

`src/integration/review-package.ts` 重写为异步有界采集：

| 项 | 行为 |
|---|---|
| 异步/有界 | `execFile` 固定 argv、无 shell、`GIT_OPTIONAL_LOCKS=0`、`--no-ext-diff/--no-textconv`；单命令 8 MiB/10s、整次 30s deadline、可 Abort |
| 记录解析 | `status --porcelain=v1 -z` NUL 记录：rename/copy 单独记录原路径，空格/中文文件名不按 whitespace 切分 |
| unborn | HEAD 不存在 → `unborn:true`、`head:null`，用 staged+unstaged diff 组合并明确标注理由 |
| 哈希预算 | untracked ≤1000、单文件 ≤8 MiB、总读取 ≤32 MiB、4 并发；`lstat` 防 symlink 跟随（不 hash 仓库外目标）；超限/跳过/不可读 → `coverage: incomplete` 并列出原因 |
| 证据落点 | 必须位于被审仓库之外（realpath 比较，避免 macOS `/var` 与 `/private/var` 误判），否则 `EVIDENCE_DIR_INSIDE_WORKTREE`；写 `.md` + `.json` 原子文件 |
| 指纹 | `fingerprint = sha256(head+diff+file hashes+status)`，供 reuse/verdict 前后复核 |

测试：`tests/unit/review-package.test.ts` 5 项（含 rename+空格/中文/未跟踪/删除、证据不得落仓库内、unborn、symlink 不跟随且降级 coverage）。

### H3-02a 证据注入与复核：完成

| 项 | 行为 |
|---|---|
| 角色判定 | 内置 `reviewer` + 既有绑定的 `spec-reviewer`/`quality-reviewer`（显式集合，不按名字含 review） |
| 证据落点 | `subagents/runs/<runId>/attempts/<attemptId>/review/`（attempt 私有目录，仓库外） |
| prompt 注入 | 仅附包路径、HEAD、coverage、文件数、fingerprint 与"不得跑 git/bash、证据不足须 blocked"的指令；完整 diff 不重复注入 |
| 非 git / 不安全目录 | 不阻断执行，但 prompt 明确 `Unavailable` 并要求 `verdict: blocked` |
| 事后复核 | 执行结束按同预算重建指纹（不落盘）：指纹变化或 coverage 变差 → 结果带 `review evidence changed during execution`，不得当作 PASS |
| 普通角色 | 不生成证据目录 |

测试：`tests/integration/review-evidence.test.ts`（证据落盘与指纹、非审查角色无证据、非 git 降级、执行中证据漂移使结果失效）。全量 262 pass。

### reviewer schema 与 verdict：完成

| 项 | 行为 |
|---|---|
| 默认 schema | 审查角色（`reviewer`/`spec-reviewer`/`quality-reviewer`）未显式给 `outputSchema` 时使用 `REVIEW_SCHEMA`；显式 schema 不覆盖 |
| 严格解析 | `parseReviewReport` 现在拒绝报表/发现的额外字段（additionalProperties:false 落地） |
| 两轴语义 | `AgentRun.verdict` 独立于执行 state：`fail`/`blocked` 不会把执行改成失败；非法结构化结果 → `verdict=undefined`（UI 显示 `Review: unverified`） |
| 传播 | `BackendResult.verdict` → 服务终态 → `AgentRun.verdict`；facade 序列化自动带出 |

测试：`tests/unit/review-verdict.test.ts`（schema 严格性、verdict 解析、角色集合）+ `admission-service` 的"fail verdict 仍 succeeded"。

未完成：

1. UI 侧展示 `Review: PASS/FAIL/BLOCKED/unverified` 与执行态分离（H4）。
2. `/subagents sdd init|bind|reuse` 窄命令与 SDD store 的 node/correlation 绑定。
3. chain 顺序与 fail→fix→fresh review 的真实 Skill 演练。

## 下一步顺序

SDD 窄命令 + reviewer schema 接线 → H3-03（Skill 单一来源与迁移）→ H4。

## 用户 Skill 迁移已应用（2026-12-03）

- 备份：`~/.pi/agent/skills/subagent-driven-development.bak-20261203-132433`
- 应用内容：`references/execution.md` 全文替换；`SKILL.md` 三处；删除 `workflows/task.js` 与 `tests/workflow.test.mjs`；旧 `validate/workflow/runs.*/reuseFrom` 引用已清空
- 回滚：`rm -rf <skill> && mv <backup> <skill>`

## H5 真实 TUI 探针与并发 claim 修复（2026-12-03）

- 新增 `probes/h5/`：faux provider + tmux 驱动，真实 Pi 1.7.0 加载 packed tarball。
- 证据：`docs/hardening/evidence/h5/pty-t72.md` 与 `evidence/h5/pty/*.txt`；覆盖 40/64/80/120/240 列单卡、后台 admitted/HUD、前台失败态。
- 真实缺陷：两个 detached runner 同时 claim 容量 token 时，第二个立即 `LOCK_HELD` 失败；修复为 `GlobalCapacity.claimAsync` 有界退避（`claimReservation` 异步、runner await），新增 `[T09]` 回归。修复后 packed TUI 两成员均 succeeded。
- 未完成：前台 success（inline child 不继承 extension provider）、partial/展开/键盘控制、serial100/长任务性能、CI 首跑。

## CI 首次实跑（2026-12-03）

- GitHub Actions：仅 Ubuntu Node 22 job；run `47057283886` 通过，324 tests / 0 fail / 5 非 mandatory skip，report 工件 `ci-ubuntu.json`。
- macOS 托管 runner 在该账户不可调度（`macos-14` 标签不支持，`macos-13` 长时间排队）；移除 CI macOS job，保留本机 arm64 的 packed TUI/PTY 证据。
- 首跑修复：
  - 门禁改为 build 先于 test，避免干净 checkout 缺 `bundle/`；
  - Node 22 事件循环在只剩 `unref()` 计时器时提前结束，导致 cancel/detached 测试 `cancelledByParent`；`SubagentService` 的 cancel race/启动 fallback timer 与 `detached-backend` 结果轮询改为引用计时器。Node 22.23.5 本机全量 324/324 通过。

## 真实用户 SDD Skill 演练（2026-12-03）

- 证据：`docs/hardening/evidence/h5/sdd-drill.md` + `sdd-drill/` 原始记录；真实 Pi 1.7.0 + 用户 Skill/agents，faux provider，无付费调用。
- 通过：worker 实现并测试通过；spec/quality 后台批次 verdict=pass/cleanup confirmed；同节点再派发被拒；`sdd reuse` 零重执行且保留 verdict。
- 修复：非审查节点无 schema 绑定；SDD delivery 工作树先于 workspace gate；detached verdict 归一；reuse 采用分支 ancestry；reuse 复制 verdict。
- 已应用：备份后把用户 Skill §1 改为 `/subagents sdd init + bind`，§2/§6 同步；spec/quality reviewer 改为只读。更新后用真实用户 Skill 与角色复跑演练再次通过。
- 自带测试：Python 10/10 通过；`runtime-smoke.mjs` 迁移到 `task` 断言后 pass（`task` 注册、旧 `subagent` 不存在、非法 action/run 被拒、无旧 workflow、reviewer 只读）。备份移至 `~/.pi/agent/backups/`，避免 `.bak-*` 同名 Skill collision。

## 性能与前台 TUI 收口（2026-12-03）

- 修复性能脚本缺少 `PI_SUBAGENTS_TEST_HOOKS=1` 导致 serial100 等真实 provider 超时；serial100 100/100（median 376ms/p95 407ms）、并发 1/2/4、300s 长任务、render 均通过。证据：`evidence/h5/perf/summary.md`。
- 新增测试进程限定的 inline provider hook；前台 TUI success 与 admitted partial 已在 packed 安装 + tmux 实测（`evidence/h5/pty/80x24-foreground-*.txt`）。
- `runBatch` 等待前立即发 admitted partial，前台卡片不再一直 pending。

## resolvedDigest 写入 admission（2026-12-03）

- `admitBatch` 在首次提交时计算并持久化 `resolvedDigest`（agent/tools/model/thinking/skills/extensions/outputSchema/mode/cwd/worktree）。
- 旧 admission 无该字段仍可读；重放返回同一 digest。测试覆盖持久化与重放稳定性。

## wait 的 unavailable DTO（2026-12-03）

- `waitFor` 不再把 `RUN_UNAVAILABLE` 当普通异常抛出；统一返回 `{kind:'unavailable'}`，前台 run/resume/wait 与 64 KiB 收据语义一致。
- 回归：unknown run 的 `task.wait` 返回 `UNAVAILABLE` 而非 rejection。

## 独立复查与 resolvedDigest 修正（2026-12-03）

- `ResolvedDigestReview`：P1 无；P2 digest 未覆盖解析后的 instructions/skill 正文/effective model；P3 测试不足以发现。
- 修复：加入 instruction/skill/context 哈希与 effective model/thinking；新增内容+模型变化会改变 digest 的回归。
- 复审确认无剩余 P1/P2。额外把 effective model/thinking 解析移到 admission try 外，模型/scope 错误不再误报 `PERSISTENCE_FAILED`。
- 全量 327/327（Node 25/22）。复审记录：`evidence/h5/reviews/resolved-digest-2026-12-03.md`。

## 展开详情 / Dashboard / Inspector 键盘（2026-12-03）

- 展开卡片显示每个成员的完整 run/attempt；折叠卡不显示 refs（`[T49]` 回归）。
- 真实 packed TUI + tmux：ctrl+o 展开/收起、Dashboard Down/Tab/filter、Inspector 滚动/search、Esc 关闭均通过。
- 证据：`docs/hardening/evidence/h5/ui-controls/`。

## resize 与 TODO/Prompt 混装（2026-12-03）

- 真实 packed TUI + `pi-session-todo`：120x32、80x24、40x12、240x60 及回到 120x32 均通过。
- TODO 位于输入框上方；Task 卡片在会话区；40x12 时 TODO 压缩为 header+`…`，输入 `NARROW_PROMPT` 仍可见。
- 证据：`docs/hardening/evidence/h5/resize-todo/`。

## npm 发布与生产替换 0.1.1（2026-12-03）

- `@jackice/pi-subagents@0.1.1` 已发布，`latest=0.1.1`，tarball sha256 `16a18294…`。
- 生产 `~/.pi/agent/npm` 已安装 0.1.1；备份 `/Users/jackice/.pi/agent/backups/pi-subagents-0.1.1-pre-20261203-174225`。
- 工具快照 `errors=[]`、`hasTask=true`、`hasSubagent=false`，`task` 来源为生产 bundle；真实 TUI `/subagents` 可用。
- 证据：`evidence/h5/release-0.1.1.md`、`evidence/h5/production-switch-0.1.1.md`。

## Gate 0.2.1 发布与生产替换（2026-12-03）

- Gate 测试 130/130；发布 0.2.1，`latest=0.2.1`，包含 headless deny 修复与 `PI_SUBAGENT_CHILD` 移除。
- 生产 Gate 0.2.1，备份 `~/.pi/agent/backups/pi-approval-gate-0.2.1-pre-20261203-180142`。
- 校验：headless 危险命令 deny 且 canary 保留；父 TUI 安全命令执行，危险命令弹窗 Esc 拒绝且 canary 保留。

## 真实付费模型验收（2026-12-04）

- 用户授权 `openai-codex/gpt-6-luna`；生产 0.1.1 + Gate 0.2.1 实测。
- 前台 oracle、后台+精确 wait、reviewer JSON 均成功；非 JSON reviewer 结果按 `structured output is not valid JSON` 失败关闭。
- 证据：`docs/hardening/evidence/h5/real-model-2026-12-04.md`。

## 两小时长任务（2026-12-04）

- `PI_PERF_LONG_MS=7200000 node --experimental-strip-types scripts/perf-long-task.mjs`
- 720 samples，7211.6s；parent 130.3/131.7/171.6 MiB，runner 133.5/135.5/173.7 MiB（min/median/max）；
- 5s 后 `leases=0`、`alive=[]`；数据 `evidence/h5/perf/long-task-2h.json`。

## 最终签收（2026-12-04）

- 用户明确指令最终签收；生产 pi-subagents 0.1.1 + Gate 0.2.2；备份 `~/.pi/agent/backups/final-signoff-20261204-111627`。
- 最终门禁 327/327 / 165 mandatory；CI `47254866353` 通过。
- 签收记录：`docs/hardening/evidence/h5/final-signoff.md`。

## pi-ui 统一 0.10.1（2026-12-04）

- 发布 subagents 0.1.2、tool-ui 1.2.7、sources 0.1.5、prompt 0.3.1、session-todo 0.1.3、lsp 0.2.1。
- 生产安装后所有消费者 dedupe 到顶层 pi-ui 0.10.1；无嵌套副本。
- 各包测试通过；生产工具快照 errors=[]、TUI `/subagents` 正常。证据：`evidence/h5/ui-unification.md`。
