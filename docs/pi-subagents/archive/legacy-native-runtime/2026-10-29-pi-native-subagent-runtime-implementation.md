# Pi 原生 Subagent Runtime 实施计划

日期：2026-10-29。状态：待审阅。唯一目标依据为[统一设计规格](2026-10-29-pi-native-subagent-runtime-design.md)。本文件已合并历史修订，只保留下列 U0–U6；不存在必交 U2a/U3a/U4a 或兼容式目标分支。

## 1. 授权与执行顺序

规格审阅批准→本计划审阅批准→U0→U1→模型/权限/工具/性能合同写回规格与计划→workflow_mode review=request 请求修订规格审阅→规格批准→更新计划审阅批准→U2→U3→U4→U5→U6。

首次计划批准仅允许 U0/U1 研究、受控探针和基线，不预先授权尚未决定的角色/模型/权限。U1 决策不得通过“等价模型”隐式变更；探针证伪后修订并重新审阅。最终批准指纹绑定具体规格、计划与决策材料。无 Pi 审阅工具时按仓库规定使用明确聊天批准，不伪造批准。

主代理负责接口、验收和授权边界；每单元一个实现者，共享工作树保持单 writer。各实现单元按 RED→实现→GREEN→相关回归交付，记录命令、退出码、原始输出和输入指纹。独立只读审查后主代理核验证据；未经授权不提交/发布。

## 2. 不变量与文件组织

审批绑定、单 writer/隔离并发、去重、UNKNOWN 阻断、独立 Evidence、目标绑定审查、用户成果保护、可恢复发布及显式 release 必须保持。可整体重写旧 Workflow，不保留旧 API、四波 DSL、角色名、通知/路径/文案解析或永久兼容层。

新运行时代码默认在 `pi/.pi/agent/extensions/subagent-runtime/`（.mjs 实现、.test.ts 测试），唯一角色配置在 `pi/.pi/agent/runtime-roles.json`，`agents/` 只存 prompt。Pi 工具薄入口在 extensions 下，直接调用同一执行服务，不引入另一套协议。下述文件按职责命名；U0 可合并职责重叠模块，但须保留明确所有权和测试覆盖。

## 3. U0 — 源码研究、现状审计及只读基线材料

负责人：主代理。依赖：初始规格/计划批准。

交付 `reports/2026-10-29-pi-native-subagent-runtime-research.md`、依赖/职责迁移表、端到端状态图与数据所有权表。固定 OMP、nicobailon/pi-subagents、至少一个轻量社区候选的 commit SHA，追踪 Session、工具权限、输出、预算、取消/清理、持久化/恢复及对应测试、许可证和已知问题。下载失败记录为未完成，不以 README 代替源码审计。

本地审计范围包括 parallel-workflow 的 production-resource/resource/workflow-resources/native-launcher/production-host/production-state/dependency-boundary/live/live-smoke/smoke-installed-runtime，以及 workflow-mode/index.ts/index.test.ts、settings、agents、README、AGENTS、coding-execute/delegation。逐项记录原依赖、目标职责、删除/重写处置和测试，不把 grep 数量当完整性证明。

workflow-mode 必查 customType、artifact 路径、工具名/action、错误文案、active_subagents 五类。AGENTS 的耦合是标准/可选角色及流程规则；工具、native key/reuseFrom/debug.run 主要在 delegation.md 与 README，不误写成 AGENTS 包含 subagent 字面。

保存 A 组只读材料：旧包/宿主版本、agentOverrides、生产 frontmatter、旧有效默认值、prompt/skills 内容、工具/上下文策略、任务数据和归一化摘要。B 组必须可用相同材料重建；旧六角色仅属实验输入，不要求进入新生产注册表。材料位于报告引用的持久 artifacts 根，附 manifest/hash，权限只读且不含凭据。

检查命令：`rg -n 'pi-subagents|runs\.(run|host)|native-receipts|async-subagent-runs|subagent' pi/.pi/agent/extensions pi/.pi/agent/skills pi/.pi/agent/README.md pi/.pi/agent/settings.json`，另逐条检查角色/规则和隐式默认值。退出条件：所有活跃路径有职责处置，外部 prompt/工具改名清单明确，源码证据可复查。

## 4. U1 — SDK/平台探针、A 基线与生产决策

负责人：单一实现者，主代理裁定。依赖：U0。

新增 sdk-resolver.mjs、sdk-smoke.mjs、bench.mjs、fixtures 与 run-tests.mjs。宿主 SDK 定位不依赖旧扩展 resolver，不另装第二份 Pi。先写跨父会话同域锁互斥/跨控制根并发计数/锁持有者崩溃但 reservation 保留/锁 FD 经 exec 进入事务 Node/CLOEXEC/最后 FD 关闭/禁止传入 Runner/helper 与事务进程被杀时互斥及回收/5 秒锁等待超时/容量域配置漂移/socket 路径长度边界与私有短路径映射探针，以及缺 SDK/版本错误/无效模型/凭据缺失/不支持 thinking/自动加载 ambient 配置/越权工具/取消卡住/进程逃逸探针，再实现受控 Session 构造，记录真实 RED/GREEN。

离线命令：`node pi/.pi/agent/extensions/subagent-runtime/sdk-smoke.mjs`；输出精确 SDK/Node/平台指纹，失败非零。真实探针显式设置批准的模型和总请求/时长/成本限制，凭据使用受控投影不入日志。macOS sandbox-exec 为 V1 唯一候选，真实越权写与 setsid/后代控制不通过则停止，不能无沙箱降级。

采集 A：30 次冷启动、30 次暖启动及固定实现/探索/审查任务；保存硬件、Provider、缓存条件、Token、RSS、I/O 和时延。明确 B 的 legacy-equivalent 投影，以及 C 的目标配置；不将角色合并后的结果当 Runtime 对照。B 仅在新执行器完成后运行，此时只冻结输入和方法。

交付 `reports/2026-10-29-pi-native-subagent-runtime-model-decision.md`：候选模型/角色/技能/工具、生产角色合并、独立审查设计、成本质量预期/风险、Provider 证据、拟定工具名/Schema、全部可观测行为变化。保留旧分配仅指 A/B 快照；C 另行决策。

U1 对 native addon 与 FD 继承 helper 两个候选输出证据，常驻锁服务排除；最终仅批准一种。helper exec 受控事务 Node，不向既有父 Pi 逆向“继承”FD；Node 使用唯一固定事务模块，helper 不写账本。核验 helper→exec Node 的 PID/进程组与最小环境，事务 Node 不读凭据且不继承 Runner 沙箱/凭据；所有短命进程计入准入资源预算和零泄漏枚举，不混入 Supervisor 槽位。验证两级锁的固定顺序/总截止时间、FD 继承/关闭/异常退出与后代泄漏；不能证明互斥则停止，不自动 fallback。

分别交付 `pi/.pi/agent/runtime-contract.json`（准入能力/域/锁/socket/并发/超时及硬上限）和 `docs/superpowers/reports/2026-10-29-pi-native-subagent-runtime-performance-contract.json`（A/B/C、样本、质量标签、阈值/目标及测量方法）。域 manifest 仅绑定 runtimeContractDigest；性能阈值修订不重签 manifest，也不阻断 Runtime 准入。监督进程和短命事务进程的启动/Ready/退出/RSS/CPU/FD/I/O、零泄漏要求均测量，硬限制归准入合同，指标目标归性能合同。

退出条件：把最终配置/权限/工具名/性能阈值及指纹写回规格和本计划，请求修订规格审阅，随后请求更新计划审阅；批准前不进入 U2。无法达到目标则修订架构，不按旧配置迁就。

## 5. U2 — 统一契约、角色与耐久存储

负责人：单一实现者。依赖：U1 决策及修订规格/计划批准。

新增 protocol.mjs、schemas.mjs、roles.mjs、store.mjs 及对应测试，创建已批准的 runtime-roles.json。导出 request/event/output 校验、resolveRole、createRun/appendEvent/readSnapshot。角色配置只认目标注册表；agents prompt 与技能闭包冻结，model/tools/launcher 等权威不重复放进 frontmatter。

按规格实现 spawn/inspect/events/cancel、runId 幂等、冻结 code/launchDisposition/重试表（未知码阻断）、状态转换、原子 journal、独占创建、owner 权限、大小限制和摘要校验。新建 run-tests.mjs 支持 protocol/store/roles，未知 suite exit=2。

RED：仅改性能阈值不触发域漂移/不阻断准入、准入合同变化需批准并对账重签、容量域四项一致性键漂移→CONTRACT_MISSING、同域第二安装 add-only 登记/重复登记不拆域不拒绝且不重置计数、manifest 损坏→STORAGE_ERROR、错误码/启动事实不匹配、未知码、非终态无回执 inspect 不误判 UNKNOWN、kind/签发者不符、对账回执覆盖原回执、model/thinking 断言与批准注册表不一致、未授权快照、调用方覆盖 roleConfigDigest、闭包变更指纹未变、请求/回执指纹不一致、同 ID 同摘要/不同摘要、并发创建、grant 漂移、角色冲突/未知模型、不受控技能继承、路径逃逸/symlink、伪造事件、重复 result、断序/中段损坏/尾截断、snapshot 不一致、超长消息。GREEN：`node pi/.pi/agent/extensions/subagent-runtime/run-tests.mjs --suite protocol`，以及 store/roles；记录测试发现数量和实际输出。

退出条件：配置权威唯一、损坏 fail-closed、A/B 测试 fixture 与生产角色配置物理隔离，无旧默认值自动回退。静态依赖检查断言生产模块不 import bench fixture/实验解析入口，生产入口传 fixtureRegistry 被拒绝；测试 harness 显式加载只读 fixture 可重建 B。Host 请求及 Supervisor 回执均持久记录同一 roleConfigDigest，inspect/benchmark 只用该字段核对配置。

## 6. U3 — 受控 Supervisor/Runner 与执行服务

负责人：单一实现者。依赖：U2。

新增 index.mjs、supervisor.mjs、runner.mjs、process-domain.mjs、context.mjs、launcher.mjs 及测试。Host 为父 Pi 内 library，不增加常驻启动服务；注入授权/沙箱端口，Runner 创建 SDK Session；Supervisor 签发 kind=supervisor 原始回执，授权 Reconcile 只签发独立 kind=reconcile 对账回执，不能执行模型提供的 host 命令。按规格持久启动意图、nonce/socket/OS 身份、序号重放、预算/背压/输出限额、取消与终态核验。

实现域→控制根固定锁顺序、共享域持久登记/reservation 与持锁枚举计数；OS 锁崩溃释放不得释放业务槽位。实现父端 client 持锁独占写 runtime/index.jsonl 及有界分页/压缩/只读归档、私有身份/socket 发现记录、execution-root 持久登记与 afterSeq 重放；索引只用于发现不重复持有执行状态。实现 runtime/blockers.json 与 reports/blockers 报告，dueAt 与通知去重持久化，裁决只通过绑定 run/generation 的用户显式批准入口；在线定时提醒，离线启动时补提示。实现跨父会话 Supervisor 硬上限与排他准入；UNKNOWN 占槽不自动释放。终态后关闭 socket/FD 并退出；具备受控进程清单及孤儿检测。无观测能力或进程域无法证明完整则 UNKNOWN/拒绝准入。

RED：进程启动每个落盘窗口崩溃、Supervisor 被杀/重启、父 Pi 退出、陈旧 socket/错误 nonce/PID 复用、系统重启、setsid 写者、SDK abort 卡住、输出洪泛/慢消费者、预算耗尽、重复取消/完成竞态、合法结果但业务 blocker、多父 Pi 多控制根同域并发超限、锁崩溃释放而 reservation 仍占槽、索引压缩崩溃/游标失效/分页遗漏、用户裁决伪造或 generation 过期/重放、锁等待 5 秒到期→CAPACITY_BLOCKED 且不改锁/槽位、helper 被杀期间事务互斥、孤儿泄漏、CAPACITY_BLOCKED 三分因及优先级/重试策略（lock_timeout 有界重试、capacity_exhausted 安全释放后刷新、unknown_writer 对账）和完整阻断清单、UNKNOWN 不释放槽、补写终态后恰好回收一次、索引崩溃窗口/损坏/重连发现、通知含额外字段被拒绝、阻断报告持久化/24 小时到期/离线补提示。GREEN：新 runner 的 lifecycle/security/recovery suites；真实角色 smoke 和沙箱拒绝写源/兄弟 Lane/控制根/全局配置证据。

运行 B 并比较 A，单独报告监督进程成本；运行 C 评估生产合同。未达批准阈值先优化，不用混入模型变化的 C 宣称 Runtime 加速。

## 7. U4 — 重构 Workflow、工具和规则

负责人：单一实现者。依赖：U3。

新增批准的 Pi 工具入口和生产 orchestrator；直接调用统一服务及 prepare/integrate/candidate/publish/release 业务操作。允许合并旧 helper；不新增 runtime-adapter/runtime-bridge/legacy reader。production-resource 的旧 runs DSL、native-launcher 新路径的旧 results[0]/asyncDir/status 假设删除。逐项收集并行结果，成功项不因另一项异常丢失。

重构 workflow-mode/index.ts 直接消费统一可信事件。工具和内部 API 共用 gate 授权；通知只唤醒查询、artifact 以 receipt manifest 引用、错误用结构化 disposition、活动锁以运行索引为依据。删除旧路径正则/通知/action 文案推断；事件终态只结算运行锁，review 独立验收目标与证据。

实现非模型工具的 TUI 审批/结构化用户裁决表单，绑定一次性 confirmationId、run/generation、展示证据摘要及直接用户交互来源；Runtime client 验证后持锁写入。RED 覆盖模型调用不能裁决、无 UI 保持阻断、确认后 generation/证据变化拒绝、授权重放拒绝。

同步修改 AGENTS 中角色职责及批准/委派条款；重点修改 `skills/coding-execute/references/delegation.md` 的工具/节点/key/reuseFrom/debug.run/恢复规则及 README。角色合并后的 ID、工具名和外部模板清单与 U1 批准表一致，不残留无效入口。

RED：非并行实现/审查/证据核查/咨询全链路，内部 API 无 tool_call 仍被 gate 约束；新 reviewer 正常建立并结算 gate，review fail/缺 artifact/错误 target 不放行，旧迟到通知不影响新交付；unknown 保留锁、明确未启动拒绝只释放自身占位；重复/伪造事件不放行。覆盖 planning、Plan、去重、父恢复、多波部分失败及用户编辑漂移。

GREEN：parallel-workflow 的 production/workflow/host/reconcile suites；`node pi/.pi/agent/extensions/workflow-mode/run-tests.mjs`；真实新工具 SDK 加载和职责覆盖 smoke。不可仅因 gate 没被触发而测试通过，正负路径必须断言 gate 状态及发布结果。

## 8. 测试入口与复制规则

subagent-runtime/run-tests.mjs 复用宿主 Pi 依赖 symlink 临时目录模式，复制配置 fixture 和相对导入闭包；无意外外部源码依赖。parallel-workflow/run-tests.mjs 同时更新固定 SUITES 与复制规则，保留跨目录相对布局，登记新增 orchestrator 测试；不能只复制顶层 .mjs/.ts。

workflow-mode/run-tests.mjs 同时修改硬编码源码复制列表与 bun 测试列表，纳入新的统一事件消费测试及依赖。离线 SDK smoke 检查工具入口可加载。运行器必须报告发现/执行数量；未登记、缺依赖或空套件非零退出，防止新测试静默漏跑。

## 9. U5 — 故障矩阵、真实链路与独立审查

负责人：单一实现者；独立 reviewer 审查，主代理核验。依赖：U4。

新增 fault-matrix.mjs、live-acceptance.mjs。每项记录注入点、预期状态、允许/禁止 publish/retry/release、进程事实、文件摘要及资源占用。覆盖规格全部故障与旧 UNKNOWN 升级路径；断言未误发布/重派/清理，而非只断言 ok=false。

`node pi/.pi/agent/extensions/subagent-runtime/fault-matrix.mjs` 后，在批准预算内运行 live-acceptance.mjs，完成双 Worker A/B→S1→C/D→Sfinal 与独立 Reviewer，保留所有原始证据。比较源 HEAD/index/refs、WIP、未跟踪文件和后续编辑。完成非并行职责验收及 A/B/C 全样本对照，不把静态/离线检查当真实模型通过。

审查唯一状态拥有者、单协议、配置唯一、无永久桥接/旧解析、角色职责覆盖、代码复杂度/依赖数和 Supervisor 零泄漏。任何业务能力缺失、安全退化或性能未达冻结合同都阻止通过。

## 10. U6 — 交付边界切换、干净安装和回退

负责人：主代理。依赖：U5 通过。

旧环境停止准入，旧运行逐一收尾。UNKNOWN 首次发现报告，24 小时未解升级用户裁决；此时限不自动解除写者阻断。用户选择调查/外部终止并核验/放弃恢复并只读归档；保留 outstanding-writer 标记。未知进程资源不得复用/清理；独立新环境仅在证明无共享写域后切换。

切换后删除旧包/subagents 配置、旧执行元数据、原生 DSL/私有协议调用和临时迁移辅助；生产仅保留统一 Runtime。旧恢复材料只读保存，原文档增加 superseded 指向，历史引用不误算活跃依赖。

同 macOS 平台独立 HOME/配置 fixture 干净安装，先验证 runtime-contract 或有效并发上限缺失时拒绝准入，并返回可执行修复指引（批准合同路径、缺失字段、安装/校验步骤，不建议绕过审批或放宽上限）；再安装已批准准入合同，证明无旧包仍完成全部 coding 职责；性能合同缺失只阻止基准/质量验收，不返回 CONTRACT_MISSING、不误报准入失败，最终交付须补齐两份合同及对应证据。预期的 fail-closed 拒绝和成功链路分别验收，不能将前者误判为安装失败。回退使用完整旧环境，仅服务新交付；不得同一任务跨 backend 重跑。输出安装、A/B/C、故障、孤儿枚举、规则/模板迁移及未决阻断报告。

退出条件：规格七项验收逐条有证据，全部职责覆盖、无活跃旧协议和重复权威，回退演练通过。不得以“删除依赖成功”替代完整验收。
