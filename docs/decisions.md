# 决策日志

- 日期：2026-11-27
- 说明：`用户决定` 为空表示尚未取得用户明确签收；未关闭的决定不得被实现层默认值替代。
- 字段：ID / 备选 / 证据 / 推荐 / 用户决定 / 日期 / 影响 gate。

## U01 — Build vs. Fork vs. Adopt

- 备选：A 薄封装 0.90.0；B Fork；C 独立实现。
- 证据：`docs/adr/ADR-000-build-vs-adopt.md`；0.90.0 有 16 个公开子路径、13 个内置角色、7.6 MiB src / 4.1 MiB bundle；pi-ui 卡片无公开组合接缝。
- 推荐：C 独立实现，条件是 P0-B–E 通过预算内硬门禁；失败切回 A/B，不强行重写。
- 用户决定：**接受计划默认路线：独立实现，保留失败切回薄封装/Fork 的条件；pi-ui 基于最新版本**（2026-11-28）
- 影响：P0-F、P1 冻结、所有后续模块边界。

## U02 — SDD / chain 迁移与写落点

- 备选：B 独立 Git worktree（v1.3 默认）；A 父 cwd（需策略变更 ADR 与实测）；重写 Skill vs 最小兼容 adapter。
- 证据：`docs/migration-report.md` §5；`task.js` 使用 `runs.run`/`runs.all`、`context:"fresh"`、`worktree:false`、固定 outputSchema；`references/execution.md` 依赖 resume/`reuseFrom`；workflow 测试 14/14。
- 推荐：写落点 B；优先改写 Skill 使用受信窄入口；`validate`/`chain` 仅在 P0-E 证明后启用；固定角色 schema + 受信恢复。
- 用户决定：**B 独立 Git worktree**（2026-11-28）
- 影响：P1 生产契约、P5-04、F36/F42–F45、R1。

## U03 — 技能来源

- 备选：仅现有用户移植 Skill；复制第二套 Superpowers。
- 证据：7 个技能路径与 SHA256 已登记；`systematic-debugging` 仍有 `superpowers:*` 名称引用；`using-superpowers` 已有 SUBAGENT-STOP 适配。
- 推荐：仅现有移植资源；P5 做名称/依赖适配，不复制第二套。
- 用户决定：**按默认：仅现有移植 Skill**（2026-11-28）
- 实现状态（2026-12-02）：包内 7 份重复 Skill 已删除，`package.json` 的 `pi.skills` 与 `files:["skills"]` 一并移除；Skill 解析只查 `agentDir/skills` 与受信 `cwd/.pi/skills`，不再有包内兜底。用户 SDD Skill 的迁移随后续 task 接口迁移完成。
- 影响：P5-01、G5、F04。

## U04 — fork context / MCP / nested / external CLI

- 备选：逐项纳入或明确降级。
- 证据：`oracle` 实际 `defaultContext=fork`；reviewer 使用 `watchdog_diff`/`contact_supervisor`；evidence-auditor 使用 4 个 web 工具；后台子会话旧行为继承 ambient extensions；未发现实际 chain 调用。
- 推荐：v1 不做 MCP/nested/external CLI；fork 仅在用户要求 oracle 等价时纳入 P0-B 探针；ambient 扩展改为显式受信 provider 或签收降级。
- 用户决定：**受控降级：去掉非原生工具；oracle 改 fresh；主代理传证据**（2026-11-28）
- 影响：P1-03、P4-04、P6、F02–F04、F22。

## U05 — auto-wake / auto-worktree / 跨退出队列

- 备选：默认不做；按实际依赖升级。
- 证据：上游 `autoResume` 默认 true；用户未显式配置；SDD 恢复依赖 resume/`reuseFrom`；实际会话 `resume` 25 次。
- 推荐：不做 auto-wake、不做 auto-worktree、不做跨退出队列；resume 必须用户明确触发。
- 用户决定：**按默认：不做 auto-wake / auto-worktree / 跨退出队列**（2026-11-28）
- 影响：P3-04、P5-04、F23/F28。

## U06 — 付费测试

- 备选：禁用（默认）；授权固定任务数与额度。
- 证据：P0 默认确定性本地 provider；当前没有付费授权。
- 推荐：P0 全程禁用；真实模型配对在用户单独授权后执行。
- 用户决定：**禁用付费测试**（2026-11-28）
- 影响：P6-02、F22、R1 签收。

## U07 — 后端与容量/性能预算

- 备选：混合（foreground in-process + background detached）；统一 detached。
- 证据：尚未执行 P0-C/D；当前不能冻结。
- 推荐：P0-F 按真实探针与 §12.2 预算决定；任何方案缺 detached 不得进 R1。
- 用户决定：**混合：foreground in-process + background detached；容量 2/8/4**（2026-12-02）
- 影响：P2、P3、P6、G0-Detached、G6；P0-C/P0-D 真实探针作为依据。

## U08 — R1a/R1b 交互与迁移差异

- 备选：两者均必需；额外依赖逐项确认。
- 证据：实际调用含 44 workflow、36 status、25 resume、13 steer、30 worktree；后台与实时控制均被使用。
- 推荐：R1a/R1b 都必须通过；前台 Esc 和后台 Inspector/stop/steer 分别取 PTY 证据。
- 用户决定：**R1a 与 R1b 均必需**（2026-11-28）
- 影响：P0-06、P4-03、F40、G4/G6。

## BUDGET-01 — P0 子门禁额度

- 备选：A/B/C/D/E/F = 2/4/8/6/4/4 小时（合计 28 小时，按 probe 分配）；或用户另行指定。
- 证据：v1.3 §11。
- 推荐：接受 28 小时上限；超出暂停并提交失败证据。
- 用户决定：**接受 28 小时上限，A/B/C/D/E/F = 2/4/8/6/4/4**（2026-11-28）
- 影响：P0-A 启动后的实际投入控制。

## OBS-01 — Pi executable 与版本

- 事实：`which pi` = 1.6.0（`/tmp/pi160`）；Bun global = 1.6.1（`~/.bun/bin/pi`）；registry latest 1.6.1。
- 推荐：P0-B–E 固定 `/Users/jackice/.bun/bin/pi`（1.6.1）；1.6.0 结果单独标注，不得混用。
- 用户决定：**固定 Pi 1.6.1（/Users/jackice/.bun/bin/pi）**（2026-11-28）
- 影响：所有真实 SDK/PTY/pack gate。

## OBS-02 — Gate 版本

- 事实：实际 `@jackice/pi-approval-gate@0.2.0`，v1.3 基线 0.1.6；npm `latest` 与本地仓库 HEAD 均为 0.2.0，没有更新的发布版本。
- 推荐：以 0.2.0 作为最新候选，重跑 G0-Bash/G4-Bash 并验证与 Pi 1.6.1 的兼容性；安全报告继续指向固定 46520e8，但需核对 0.2.0 行为差异。
- 用户决定：**先升级到与 1.6.1 配套的已验证 Gate；当前 latest 已是 0.2.0，因此执行 0.2.0 对 1.6.1 的验证，无更新版本可升级**（2026-11-28）
- 影响：G0-Write/Bash、G4-Bash、F09/F10/F41。

## OBS-03 — pi-ui / TODO 版本

- 事实：npm `latest` = 0.4.2，`next` = 0.9.0；本地 pi-ui 仓库 develop 为 0.9.0；已装顶层仍是 0.5.0，pi-tool-ui 1.2.3 嵌套依赖 0.9.0。pi-session-todo 0.1.2。
- 推荐：以 **pi-ui 0.9.0** 为最新基线；该版本已导出 `ToolCard`、`OutputBlock`、`CodeBlock`、`BashView`、`WriteView`、`ReadView`，不再是 v1.3 §7.1 的“待交付”状态。pi-tool-ui 1.2.3 的 peer 精确要求 Pi 1.6.0，与选定的 1.6.1 存在 peer 冲突，需 P0-06/P4-04 实测。
- 用户决定：**pi-ui 基于最新版本 0.9.0；与 Pi 1.6.1 / pi-tool-ui 1.2.3 的兼容性纳入 P0-06 验证**（2026-11-28）
- 影响：G4-UI、F15/F17、P0-06。

## OBS-04 — 目标仓库与 npm 名称

- 事实：GitHub `jackice/pi-subagents` 已存在，为 `nicobailon/pi-subagents` 的公开 fork（0.83.0）；npm `@jackice/pi-subagents` 未占用。
- 推荐：新独立仓库不复用该 fork；本地目录 `pi-subagents`，远端名称待定；npm 名 `@jackice/pi-subagents`。
- 用户决定：**pending**
- 影响：P0-A 提交、P6-03 pack/发布。

## P0-04-LOCK-01 — advisory lock 例外

- 备选：修改计划接受 O_EXCL claim + lease；引入原生 advisory lock 依赖；改用 Linux flock/SO_PEERCRED。
- 事实：macOS 无 `flock` CLI，Node 无内置 flock；当前实现为 `open(...,'wx')` claim + controller lease/epoch。
- 用户决定：**接受 O_EXCL claim + lease 作为受控例外**（2026-11-30）
- 影响：P0-04 锁选型；stale lock 仅在显式 takeover/release 路径删除，仍需身份/epoch 校验。

## R2R3-DESIGN-01 — R2/R3 与 nicobailon 设计

- 事实：当时的调整依据是 `nicobailon/pi-subagents` 的设计：显式 child extension、capability ceiling、structured delegation、前台 native session、独立 background runner；见计划 §1.1 与 `docs/standalone-background.md`、`docs/extension-api.md`。
- 已采纳的 nicobailon 语义：命令取消按 exact tuple 定位；`cancel_requested` 只是请求，`cancelled` 才表示 backend 已 settle；stale id 不会命中后续命令；取消不自动等于副作用已消失。
- 未采纳/不能由该设计消除：nicobailon 的 command.cancel 最终仍调用 Pi 原生 bash cancellation，不能消除 Pi SDK `signal.aborted` → `await fsAccess(cwd)` → `spawn` 的微窗口；launcher 只改变 runner 运行位置，不改变该执行边界。
- OMP 对齐另属审批策略语义（critical patterns/ruleSegments/hasBashApprovalShellControl），不是 R2/R3 的执行器方案。
- 可选路径：
  1. Pi SDK 上游增加同步 pre-spawn hook；
  2. Gate 通过公开 `BashToolOptions.operations` 接入独立审计的 shell 执行边界（需单独实施计划、等价回归）；
  3. 用户显式接受 R2/R3 残余风险，或 Bash 档位 blocked。
- 用户决定：**按 nicobailon 语义收口，接受 R2/R3 残余风险**（2026-11-30）。
  - 不声称授权-spawn 原子性；
  - 取消回执区分 `cancel_requested` 与 `cancelled`；
  - 已授权命令在 fsAccess→spawn 微窗口内仍可能启动，可能产生不可回滚副作用；
  - deny/timeout 路径仍要求 spawn=0；
  - 不复制第二套 shell runner。

## P0-07-RES-01 — skills required/optional 与许可

- 事实：7 个核心 skill 的 SHA256 与 migration-report §7 一致；brainstorming 存在；核心 skill 目录没有 LICENSE 文件。
- 用户决定：
  - **全部 skills 按 optional 按需加载，不新增 required**；
  - **接受 skill 为本地/用户自备资源，许可证缺失作为残余风险记录**（2026-12-01）。
- 影响：P0-07 资源/skills 半部分按 optional + accepted residual 收口；后续发布若包含这些 skill，需要单独许可审查。

## P0-06-PLATFORM-01 — peer credential 与 10x2

- 事实：macOS 无 Linux `SO_PEERCRED`；现有替代为 socket 0600、owner uid 校验、controller lease。Pi 1.6.1 的 10x2 TUI 启动被上游帮助/布局占满，20 列可用；20x40 dashboard 已通过。
- 用户决定：
  - **接受 0600 + uid + lease 作为 macOS 受控替代**；
  - **接受 10x2 为上游限制，要求 20 列路径通过**（2026-12-01）。
- 影响：P0-06 不因 macOS peer credential 或 10x2 阻塞；Linux SO_PEERCRED 留作未来平台验证。

## P0-06-SCOPE-01 — UI 组合范围收窄

- 事实：P0-06 已过 HUD/Inspector/dashboard/cancel/20 列/平台限制；switch/fork/tree/reload、TODO/Prompt/Tool UI 组合、pi-ui 0.9 / pi-tool-ui 1.2.3 实测尚未完成。
- 用户决定：**收窄 P0-06 到 HUD/Inspector/dashboard/cancel/窄宽**；上述组合移到 P4-03/P4-04（2026-12-01）。
- 影响：P0-06 可按当前范围收口；G0-UI 仅表示 P0 最小 UI，G4-UI 仍必须完成完整组合与版本兼容。

## G0-WRITE-SCOPE-01 — G0-Write/Bash 范围

- 事实：native write/edit 与 P0-05 Gate 已通过；worktree/lease、同 root 冲突、独立 root、无自动 merge 尚未实现/验证；计划将这些放在 P4-01。
- 用户决定：**收窄 G0-Write/Bash 到 native write/edit + Gate**；worktree/lease 与冲突调度移到 P4-01/G4-Write（2026-12-01）。
- 影响：G0-Write/Bash 可按当前范围收口；G4-Write 仍必须完成完整 worktree/lease 与冲突证据。

## P1-04-ROLES-01 — 逐角色有效配置签收

- 事实：settings doctor 输出 7 个已加载角色、10 个 overrides、warnings 0；defaultContext=fresh 已按 canonical 接受。
- 用户决定：**批准全部 7 个角色当前 effective 配置**（2026-12-01）。
- 影响：P1-04 可收口；后续角色权限变化需重新签收。

## P1-03-F45-01 — model-facing action 冻结

- 事实：计划 §10 冻结集合为 list/run/parallel/status/wait/cancel/steer/follow_up/resume，并要求模型 action 拒绝 reuseFrom/outputSchema。
- 用户决定：**按计划冻结，移除模型入口的 reuse 与 outputSchema，保留 facade/internal 能力**（2026-12-01）。
- 影响：`subagent` tool schema 不再暴露 reuse/outputSchema；facade 仍可控制调用。

## P1-03-ROLES-01 — F35 角色范围

- 事实：当前候选 7 个用户角色已签收；旧内置 reviewer/evidence-auditor/oracle 的工具含非原生 watchdog_diff/contact_supervisor 或 fork+bash，旧包已移除，迁移本为 blocked_pending_user_decision。
- 用户决定：**P1-03/F35 收窄到 7 个已签收角色；3 个旧内置角色移到 P5/SDD 迁移**（2026-12-01）。
- 影响：P1-03 不再要求 10 角色齐全；P5-02/P5-04 必须补 R0 reviewer/scout 与受控降级模板。
