# Release evidence（已签收：2026-12-04）

> 本文件是**最终交付证据汇总**。最终签收记录见 `evidence/h5/final-signoff.md`。
> 生成时间：2026-12-03。

## 1. 候选与版本

| 项 | 值 |
|---|---|
| 仓库 / 分支 | `github.com/jackice/pi-subagents`，`main`（本轮 33 个提交，基线 `0d836b7`） |
| 包版本 | `@jackice/pi-subagents` 0.1.2（tarball sha256 见 §4） |
| 宿主 | Pi 1.7.0（本地生产）/ 1.6.1（最低端，bun cache 离线可复现） |
| 运行环境 | macOS 26.7.3 arm64；Node 25.9.0（CI 目标 Node 22）；Bun 1.3.14 |
| 配套包 | pi-ui 0.9.3、pi-tool-ui 1.2.6、pi-approval-gate 0.2.2 |
| 配套包 | pi-ui 0.10.1、pi-tool-ui 1.2.7、pi-approval-gate 0.2.2（见 `evidence/h5/ui-unification.md`） |

## 2. 门禁执行（可复跑）

```bash
bun run verify:release    # = node scripts/verify-release.mjs --require-mandatory --report release-report.json
```

最近一次结果：`pass:true`，**327 tests / 327 pass / 0 skipped**，165 mandatory 全部实际执行且通过；
typecheck/build/pack 全 exit 0；tarball 6 文件（`LICENSE/README/bundle×3/package.json`），sha256 `16a18294…`。
报告：`docs/hardening/evidence/h5/release-report-0.1.1.json`（发布提交 `f3129738`）；`evidence/h0/release-report-2026-12-02.json` 为更早快照。
typecheck/build/pack 全 exit 0；tarball 6 文件（`LICENSE/README/bundle×3/package.json`），sha256 `4856e69b…`。
报告：`docs/hardening/evidence/h5/release-report-0.1.2.json`（发布提交 `546fb41a`）；`evidence/h0/release-report-2026-12-02.json` 为更早快照。

## 3. 功能与正确性证据（按计划阶段）

| 阶段 | 证据 |
|---|---|
| H0 基线/契约 | `docs/hardening/baseline.md`、`compatibility.md`、`task-contract.md`、`probes/h0/*`（1.6.1 与 1.7.0 双版本全绿）+ 红测复现 |
| H1 存储/身份/容量/锁 | `storage/{atomic,run-store,admission-store}`、`runtime/{identity,lock,capacity,claim,repair}`；T01/T02/T03/T05/T08/T10/T64 |
| H2 生命周期/准入/隔离 | prepare→ready→run、拒绝静默 inline、runner token claim、工作区准入、`task` 唯一工具、工具 allowlist/来源核对；T12/T18/T20/T65/T04 |
| H3 结果/SDD | usage 本轮归因、reuse 拒绝矩阵、reviewer Git 证据与指纹复核、verdict 两轴、SDD `init/bind/status/reuse`、delivery 派发一次、Skill 去重与单源解析；T25/T27/T40/T45/T55/T56/T57/T58；真实用户 Skill 演练见 `evidence/h5/sdd-drill.md` |
| H4 UI | pi-ui 依赖（external）、Task 单卡、HUD aboveEditor、Dashboard/Inspector 列宽与两轴展示；T31/T34/T49/T53（本地渲染层） |
| H5 发布 | 门禁脚本 + CI（Node 22，ubuntu/macos）、packed 四包组合、回滚演练；T62/T64（含 packed CLI） |

## 4. packed 组合（真实安装）

- 四 tarball 前缀安装 → resolver 得 Pi 1.7.0；真实 `pi --print` 加载四个扩展输出 `H5_COMBINATION_OK`；
- 工具快照：`active=read,bash,edit,write,task`，`task` 来自 Subagents bundle，`bash` 来源仍是 Gate；
- packed `pi-subagents-repair` 的 dry-run/apply/备份/幂等均通过；
- tarball sha256 与复跑命令：`docs/hardening/evidence/h5/combination.md`、`tarball-sha256.txt`。

过程中发现并修复：硬链接锁临时文件泄漏（`src/runtime/lock.ts`，含回归测试）。

## 5. 回滚

`docs/hardening/evidence/h5/rollback-drill.md`：旧版安装 → 候选升级 → **先维修后回滚** → 旧版启动、数据保留、旧 run 不重放。
关键约束：`pi-subagents-repair` 只存在于候选包，回滚前必须先处理 stale 锁/unknown 槽。

## 6. 未完成 / 待用户在场（不得当作已通过）

| 项 | 状态 | 说明 |
|---|---|---|
| CI 首次实跑（ubuntu Node 22） | pass | run 47057283886；324 tests / 0 fail / 5 非 mandatory skip。macOS 托管 runner 不可调度，改由本机 ARM64 证据覆盖 |
| 真实 TUI/PTY 验收 T49/T52/T60/T72 | pass | packed + tmux：40–240 列单卡、后台 admitted/HUD、前台 success/partial、展开 refs、Dashboard/Inspector 键盘；resize 120/80/40/240 + TODO/Prompt 混装通过（`evidence/h5/ui-controls/summary.md`、`evidence/h5/resize-todo/summary.md`） |
| 性能预算对照（serial100/长任务/render） | pass | serial100 100/100、并发 1/2/4、300s 与 2h 长任务、render 均通过；见 `evidence/h5/perf/summary.md` |
| Gate 新版发布到 registry | pass | `@jackice/pi-approval-gate@0.2.2` 已安装生产；0.2.1 headless/TUI 校验与 0.2.2 Gate tests 130/130 通过（`evidence/h5/release-gate-0.2.1.md`、`final-signoff.md`） |
| 用户 SDD Skill 迁移应用 | pass | 已备份并应用：§1 改运行时 `init/bind`，审查角色改为只读；真实 Skill 演练通过（`evidence/h5/sdd-drill.md`）。旧脚本保留但不再调用 |
| 真实付费模型验收 | pass | 2026-12-04 用户授权 `openai-codex/gpt-6-luna`；前台/后台+wait/review schema 实测通过，见 `evidence/h5/real-model-2026-12-04.md` |
| 独立 reviewer 子代理 | pass（代码层） | `ResolvedDigestReview` 复查 P1 无、P2/P3 已修并回归（`evidence/h5/reviews/resolved-digest-2026-12-03.md`）；环境门禁仍见上表 |
| 生产替换 | pass | 2026-12-03 安装 npm 0.1.1；备份与回滚见 `evidence/h5/production-switch-0.1.1.md` |

## 7. 残余风险

1. `real-runner-lease` 在并行全量下偶发超时（单跑/连续全量通过），根因未定位。
2. 生产 inline child 使用独立 `ModelRuntime`；extension 动态注册的 provider 不会继承到 child。测试 hook 可注入确定性 provider，仅用于验收。
3. 模型路径无 per-call `outputSchema`；机器校验结构化输出需走受信 Facade。
4. 审查证据只覆盖 Git 可见状态；未跟踪大文件/二进制标 `coverage: incomplete`。
5. 同 UID 任意进程篡改不在威胁模型内（不承诺沙盒）。

### 生产演练发现并修复

真实 delivery 演练（`smoke2`）发现：错误结果且无 members 时卡片显示 `✓ · 0 agents`。已修：`renderResult` 对 `isError && members.length===0` 强制 error 态，并加 `[T49]` 回归；门禁 322 tests / 160 mandatory 通过。

## 7.1 第三轮独立复查（2026-12-03）

`reviewer`/`oracle` 增量复查结论：仍不可签收。B1/B5/B6 已修（T08/T66 回归），B2 已修（恢复路径校验 manifest nonce，T02 回归）；B3/B4 已修（重放校验 digest/owner/branch、cancel/confirmCleanup 走 owned、resume 摘要不可变、task 重放核对 initialAttemptId）。详见 `evidence/h5/reviews/third-round-2026-12-03.md`。

## 8. 签收

- **最终签收：通过（2026-12-04，用户明确指令）**。详见 `evidence/h5/final-signoff.md`。
- **签收后维护更新**：pi-ui 统一到 0.10.1，pi-subagents 0.1.2 / tool-ui 1.2.7 / sources 0.1.5 / prompt 0.3.1 / session-todo 0.1.3 / lsp 0.2.1；生产无嵌套副本，复验通过（`evidence/h5/ui-unification.md`）。
- 实施者自检：已完成（§2 门禁 + §3/4/5 证据）。
- 独立 reviewer：**代码层确认已完成；整体仍不建议签收（原因均为环境门禁）**。
  - 最终一轮增量确认（代码提交 `c9f9ae5`/`1722d22`）：B7 的 null-leaf 缺口与错误卡片均已关闭；未发现新的代码 P1；其保留意见"报告与 HEAD 不一致"已由 `scripts/check-report-commit.mjs` 机械校验解决（`offenders: []`）。
  - 仍阻断签收：CI 首跑与工件、T49/T52/T60/T72 真实 PTY/性能、T29/T47/T73 用户 Skill 演练、Gate registry 复验、用户签收与生产替换批准记录（生产替换已获批准并记录在 `evidence/h5/production-switch-*`）。
- 早期结论（保留历史）：独立 reviewer 首轮判定"不建议签收"。`reviewer` 与 `oracle` 两个只读子代理均成功运行（HEAD `01dc1c6`），输出见 `docs/hardening/evidence/h5/reviews/{spec-review,quality-review}-2026-12-03.md`。
  - 规格审查：4 个门禁全部"证据不足"（T11/T13/T14/T17 无标记、T29/T47/T73 未做、T74 无标记、CI 首跑 pending），另报准入旁路与 unknown 槽无法释放两项阻断。
  - 质量审查：12 条发现，其中 11 条 P1 阻断（控制操作缺 owner 校验、`createMany` 绕过策略、持久化失败仍执行、锁竞争 unhandled rejection/槽泄漏、reattach 重复占槽、损坏槽被覆盖、RunStore 跨进程终态覆盖、admission 崩溃不可恢复、SDD 登记晚于启动、confirmCleanup 不释放 unknown 槽、result.json 采纳可伪造成功）+ 1 条 P2（review 证据误用 cwd 作 Git 根）。
  - 实施者已逐条核对关键代码位置，全部属实；修复前不得签收、不得替换生产。
  - 修复进度（review 后）：#11 结果证据严格 envelope（`src/runtime/result-envelope.ts` + runner 写入 + run-store/detached 校验 + T02）；#6 损坏槽占位不覆盖（`capacity.occupancy` + repair 报告 + T08/T64）；#4 释放路径锁竞争不再抛 unhandled（有界异步重试 + 本地 active 结算 + 回归测试）；#10 `confirmCleanup` 按 ref/token 释放 retained unknown 槽并恢复调度（含幂等）；附带修正 #5 的一部分：`reattach` 优先接管既有 reservation 而不是新占槽。#1 任务工具的控制/查询入口统一校验 session owner（`assertOwner`，跨 session → `FORBIDDEN`，含 status/wait/cancel/steer/resume/follow_up 回归测试）；#2 `createMany` 应用与 `admitBatch` 相同的 `assertWorkspacePolicy` 与全局排队计数（后台写/混批零派发），工作树字段透传。#3 启动前强制持久化：新增 `onBeforeStart`，失败 → `PERSISTENCE_FAILED` 且 backend 零启动（index 传入 `store.save`，回归测试）；#7 跨进程终态保护：`RunStore.save` 在 runtime lock 内重读权威记录再比较，`countByState` 合并他进程新增记录（锁竞争用 `withRuntimeLockRetry` 有界短重试）；两条跨进程回归测试。#8 admission 成员快照：成员持久化 `task/cwd/tools`，重启重放从快照重建为 `availability=unknown`（`not re-dispatched`），不再静默消失或重派（含回归测试）；#9 SDD 节点占用前移：`claimNode` write-once 占用先于 admission 提交与 pump，准入失败释放本次占用，同一 toolCall 幂等、异调用 `SDD_NODE_ALREADY_DISPATCHED`（含回归测试）。#12 review 证据先解析 Git 顶层并统一用于哈希/输出边界（子目录回归测试：`pkg/nested/a.txt` 正确、证据落仓库内被拒）；#5 剩余：`reattach` 对既有 reservation 用原身份 claim，失败即拒绝 attach，不再新占槽（含回归测试）。审查 12 条全部处理完毕。

facade `spawn`/`spawnMany` 已收敛到 `admitBatch`：envelope id 作为稳定 requestId，`deriveApiDelegationId` 派生 delegationId，重放先查已提交 admission（不取新 worktree、不重派），`worktree` 必须为 boolean；新增 T67 回归测试。`resume/followUp` 也已收敛到 `admitBatch`：requestId 由 envelope id + 源 attempt + 方法派生，重放返回已提交 attempt（不新建），worktree/sessionPath 继承并重新校验；新增 T67 回归。SDD 受信 coordinator 也已收敛到 `admitBatch`：节点身份按 delivery+correlation 稳定派生，delegationId/requestId 由 UUIDv5 生成，同一节点重放不重派，只有已 `bind` 的节点写派发索引（新增 T57 回归）。

### 第二轮复查（2026-12-03）与修复

| 复查发现 | 处理 |
|---|---|
| 释放重试扫描全部 job（会误释放运行中任务） | 改为 `pendingReleases` 集合，只重试待释放 job |
| `confirmCleanup` 释放失败后被重试过滤排除 | 同上，进入 pending 集合重试 |
| detached 结果仍有原始 JSON 强转路径 | 全部改走 `parseResultEnvelope`（含 attach/等待路径） |
| SDD coordinator 未先占用节点 | admission 前 `claimNode`，失败释放 |
| admission 重放不校验 owner/digest（N1） | 重放校验摘要与 owner，不符拒绝 |
| facade resume 重放使用原始 envelope id（N2） | 已修：预查改用派生 requestId、摘要不符 CONFLICT、重放先于状态校验 |
| 控制入口缺 branch 可见性 | 部分修：`task` 工具全部控制/查询动作传 `branchIds(ctx)` 校验分支可见性；facade 仍只显式校验（未加 assertOwner，避免与无 sessionManager 的受信上下文冲突，继续跟踪） |

仍 open（复查确认）：N2 facade resume 重放 key/顺序、branch 可见性、`createMany` 未委托 admission、`task` 的 resume/follow_up 仍走 create、countByState 旧缓存、admission-only 成员启动恢复、detached result nonce 校验。

剩余（计划门禁）：CI 首跑、真实 PTY/性能、Skill 迁移与用户签收。
- 用户签收：**未完成**。
