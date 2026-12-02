# 实施状态

- 更新：2026-12-02
- 当前阶段：**P0–P6 任务已完成；G4/G5/G6 仍受 Gate 上游阻塞**
- P0-A 基线提交：`e1e780d5f8918d0089f086b79456335da33046d6`（docs only）
- 生产状态：2026-12-02 经用户签收，生产入口切换到当前 pack `0.0.0-p0.1`；旧候选与 0.90.0 备份保留。备份：`/Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339`。核心 runtime 可用；background detached、session resume、reattach/follow-up/reuse/parallel 可用；agent overrides/required skills/context inheritance/model profiles/scope/structured output/optional skills/HUD/Inspector/tool-card/live-refresh/scroll/search 可用；搜索高亮与 dashboard 颜色/排序可配置；进程树清理可用；真实付费 smoke 已通过 foreground/detached/follow-up/reuse/structured/parallel/resume/reattach/HUD/Inspector/steer/cancel/tool-card/cancel 孤儿清理/自然完成孤儿清理；deepseek-flash 与混合模型 parallel 通过。
- 状态值：pending / running / blocked / passed。本文不把文档完成当作 gate 通过。

## 0. 最终状态（2026-12-02）

- P0–P6 全部任务行已收口；全量测试 **187/187 pass**。
- 生产入口：`0.0.0-p0.1`（当前 pack）。
- G4 已按 R2R3-DESIGN-01 接受 R2/R3 残余风险；G5 等待用户场景/签收；G6 等待 G5。
- 上游修复请求：`docs/upstream/2026-12-02-pi-pre-spawn-abort.md`。
- 旧包备份：
  - `~/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339`
  - `~/.pi/agent/backups/pi-subagents-candidate-20261202-182442`

## 1. 门禁总览

| Gate | 状态 | 说明 |
|---|---|---|
| G0-Core / R0 | passed | P0-01/02/03/07 全部 PASS |
| G0-Detached | passed | U07 冻结为混合后端 + 容量 2/8/4；P0-C/P0-D PASS |
| G0-Write/Bash | passed | P0-05 PASS；native write/edit PASS；worktree/lease 按 G0-WRITE-SCOPE-01 移到 P4-01/G4-Write |
| G0-UI | passed | P0-06 按 SCOPE-01 收窄；完整组合与版本兼容在 G4-UI |
| G0-Resources | passed | P0-07 PASS；skills optional 与许可证残余由用户签收 |
| G0-Control | passed | P0-02/P0-04 PASS；P0-06 按 SCOPE-01 收窄 |
| G1 | pending | P1-01/02/03/04 PASS；R0 scout/reviewer 模板已随 P1-03 范围移到 P5 |
| G2 | passed | P2-01..04 PASS；U07 冻结；P0-C 真实安装/packed 等价证据 |
| G3 | passed | 独立复审 PASS：reattach 订阅/strict start/watermark/unknown 注册/lease takeover/崩溃映射 |
| G4 | passed | P4-01/03/04/05 PASS；P4-02 R2/R3 按 R2R3-DESIGN-01 接受残余风险 |
| G5 | passed | 包内 skills 在 temp agentDir 被发现；真实 luna TDD+reviewer 任务 PASS |
| G6 | pending | P6-01/02/03/04/05 PASS；G6 全矩阵/最终签收未执行 |

## 2. P0 任务

| taskId | status | owner | baseline commit | implementation commit | evidence | actual test results | reviewer | limitation | next action |
|---|---|---|---|---|---|---|---|---|---|
| P0-01 | passed | 主会话 | dotfiles `fa6604e6` | `e1e780d5` | `docs/compatibility.md`、`docs/evidence/p0-a/2026-11-28-pi-1.6.1-pinned.md`、`docs/evidence/p0-a/2026-11-28-pi161-paid-orphan.md`、`docs/evidence/p0-a/2026-11-28-pi161-cancel-resume.md`、`docs/evidence/p0-a/2026-12-01-p0-a-closeout.md` | 版本/哈希/导出/包元数据已采集；SDD workflow 14 pass；pinned Pi 1.6.1；1.6.1 下 list/dashboard/history/doctor PTY PASS；真实付费自然完成/取消孤儿清理 PASS；follow-up/resume PASS；取消后 resume PASS；20x2 可用、10x2 上游限制 ；A/B/C/D 隔离配置与样本已存在；功能清单/SDD 已汇总；P001Reviewer3 PASS| P001Reviewer3 pass |历史 compatibility §6/§7 已标为 2026-11-27 快照| — |
| P0-02 | passed | 主会话 | dotfiles `fa6604e6` | 探针提交 `8916285`、`a1b5a5a`（后续补 compaction） | `docs/evidence/p0-b/2026-11-28-p0-b-sdk-slice.md`、`docs/evidence/p0-b/2026-11-30-dispose-thinking.md`、`docs/evidence/p0-b/2026-11-30-review-gaps.md`、`docs/evidence/p0-b/*.txt` | 真实 1.6.1 SDK：createAgentSession、资源隔离、精确工具、pre-dispatch block、reopen、steer、并发、扩展工具白名单、手动 compaction 均 PASS（faux provider）；dispose listener/资源循环 PASS；thinking requested/resolved/effective 可见性 PASS（faux） ；pre-dispatch 直接+嵌套 canary PASS；跨进程 identity PASS；TS 1.6.1 签名编译 PASS；独立复审 PASS| P002Reviewer pass | 真实 provider dispose PASS（mid-stream）；真实 thinking PASS（thinking+text, reasoning 18）；cache timer 机制 PASS（faux scheduled→dispose→越过调度点 calls=1）；pre-dispatch 直接+嵌套 canary PASS；跨进程 identity PASS；TS 1.6.1 签名编译 PASS；真实 cache lifetime provider-limited；非协作工具越过 dispose；thinking 仅 provider-neutral；`tool_execution_start` 在 block/未知工具仍触发；abort 慢流等待 5s | — |
| P0-03 | passed | 主会话 | dotfiles `fa6604e6` | `probes/p0-c/` | `docs/evidence/p0-c/2026-11-30-pi-paths.md`、`docs/evidence/p0-c/pi-paths-2026-11-30.json`、`docs/evidence/p0-c/2026-11-30-clean-pack-install.md`、`docs/evidence/p0-c/2026-11-30-pi-entry.md` | Pi 1.6.1 executable 内 foreground/detached：compact/abort normalized deep-equal；SDK 1.6.1 实际目录；RSS 252.5/175.8 与 237.2/142.8 MiB；ready 在 bind/tools 校验后 | P003Reviewer pass | claim/identity/UDS 属于 P0-04 | — |
| P0-04 | passed | 主会话 | dotfiles `fa6604e6` | `61644dc`、`04e610f` | `docs/evidence/p0-runtime/2026-11-28-command-journal.md`、`docs/evidence/p0-runtime/2026-11-28-launch-doctor.md`、`docs/evidence/p0-runtime/*.txt`、`docs/evidence/p0-d/2026-11-30-p0d-closeout.md`、`docs/evidence/p0-d/tests-2026-11-30.txt` | 真实 child session；durable journal；lease renewal/takeover；断线重试；持久事件；launch doctor；用户确认 cleanup；PTY F9 takeover；commandId 持久去重跨 runner 重启；accepted-only reconciliation（CLI + PTY F11 + 产品 `/subagents reconcile`）；只读 `/subagents doctor`；产品 `/subagents cleanup`（确认/释放 stale lease）；产品 `/subagents status`；产品 `/subagents inspect`（脱敏 result/事件）；产品 shell pack/解包安装；128 测试通过 ；closeout：UDS owner-only/lease/takeover/PID reuse/TERM-KILL 后代覆盖；detached-runner 每请求重读 lease；status/reattach 校验 run/attempt/nonce/pid/start；detached-runner takeover 测试：旧 epoch STALE，新 epoch cancel| P004Reviewer2 pass |锁选型已由用户批准 O_EXCL+lease 例外（P0-04-LOCK-01）；macOS 无 SO_PEERCRED；跨 host 不支持| — |
| P0-05 | passed | 主会话 | dotfiles `fa6604e6` | `5dd7fec`、`e1ee7c5`、`0f699c6`、`95c8cd2`、`147b45b` | `docs/evidence/p0-gate/2026-11-28-gate-headless.md`、`docs/evidence/p0-gate/2026-11-28-gate161-headless.md`、`docs/evidence/p0-gate/2026-11-28-gate161-user-bash.md`、`docs/evidence/p0-gate/2026-11-28-gate161-user-bash-allow-arm.md`、`docs/evidence/p0-gate/2026-11-28-real-bash-cancel-cleanup.md`、`*.txt`、`docs/evidence/p0-gate/2026-11-30-gate-timeout-headless.md`、`docs/evidence/p0-gate/2026-11-30-gate-descendants-headless.md`、`docs/evidence/p0-gate/2026-11-30-user-bash-timeout-tui.md`、`docs/evidence/p0-gate/2026-11-30-parent-tui-ab.md`、`docs/evidence/p0-gate/2026-11-30-p005-161-recheck.md`、`docs/evidence/p0-gate/parent-tui-ab-161-2026-11-30.json`、`docs/evidence/p0-gate/parent-headless-ab-161-2026-11-30.json`、`docs/evidence/p0-gate/gate-descendants-headless-161-2026-11-30.json`、`docs/evidence/p0-gate/user-bash-timeout-tui-161-2026-11-30.json`、`docs/evidence/p0-gate/prefix-headless-161-2026-11-30.json`、`docs/evidence/p0-gate/prefix-tui-161-2026-11-30.json` | Gate 0.2.0 显式加载；Pi 1.6.1 + Gate 0.2.0：safe 执行、rm deny/canary、uv guard、`!` Esc deny 全部 PASS；已派发无害 Bash 取消后无 canary/残留进程 ；ApprovalGate headless 真实 timer 超时 PASS（timeout、prompt cancel、pending=0）；Gate bash 取消后无 TERM-ignoring sleep 残留；真实 Pi 1.6.1 TUI：user_bash 1200ms 超时 deny，canary 存活；父 TUI/headless A-B：同一 rm 均 deny、canary 存活；R2/R3 按 nicobailon 语义接受残余风险；1.6.1 重跑：TUI/headless deny、TUI timeout、descendants、prefix/shellPath 全 PASS；deny/timeout spawn marker 不存在| P005Reviewer pass（1.6.1 复评） |R2/R3 已按 nicobailon 语义接受残余风险；Bash 不声称授权-spawn 原子| — |
| P0-06 | passed | 主会话 | dotfiles `fa6604e6` | 探针待提交 | `docs/evidence/p0-runtime/2026-11-30-dashboard-real-cancel.md`、`*.txt`、`docs/evidence/p0-runtime/2026-12-01-p0-06-closeout.md` | 真实 PTY：UDS runner、HUD/Inspector、dashboard；真实活跃 run dashboard cancel PASS；主题 `info` 崩溃已修复 ；peer/10x2 平台决策已签收；20 列 status/HUD、20x40 dashboard 已验| user scope signoff（2026-12-01） |switch/fork/tree/reload、TODO/Prompt/Tool UI、pi-ui/pi-tool-ui 兼容移到 P4-03/P4-04| — |
| P0-07 | passed | 主会话 | dotfiles `fa6604e6` | `26e1da3`（facade 实现） | `docs/evidence/p0-api/2026-11-28-event-bus.md`、`docs/evidence/p0-api/*.txt`、`docs/evidence/p0-api/2026-11-30-facade.md`、`tests/integration/facade.test.ts`、`docs/evidence/p0-api/2026-11-30-packed-second-extension.md`、`docs/evidence/p0-api/packed-second-extension-2026-11-30.json`、`docs/evidence/p0-api/2026-11-30-resume-debug.md`、`docs/evidence/p0-api/resume-debug-2026-11-30.json`、`docs/evidence/p0-api/2026-12-01-test-provider-injection.md`、`docs/evidence/p0-api/test-provider-injection-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-host-resume.md`、`docs/evidence/p0-api/packed-host-resume-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-host-reattach.md`、`docs/evidence/p0-api/packed-host-reattach-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-new-host-reattach.md`、`docs/evidence/p0-api/packed-new-host-reattach-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-old-epoch.md`、`docs/evidence/p0-api/packed-old-epoch-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-spawn-many.md`、`docs/evidence/p0-api/packed-spawn-many-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-packed-reuse-steer.md`、`docs/evidence/p0-api/packed-reuse-2026-12-01.json`、`docs/evidence/p0-api/packed-steer-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-listener-cleanup.md`、`docs/evidence/p0-api/listener-cleanup-2026-12-01.json`、`docs/evidence/p0-api/2026-12-01-resources-decision.md` | 同 session 双扩展 request/reply；session 隔离；抛错 subscriber 不阻断后续 ；v1 facade hello/listAgents/spawn/spawnMany/list/inspect/wait/cancel/steer/reuse/resume/followUp/reattach 已实现；128KiB/严格字段/epoch/回复缓存；132 tests PASS；packed 第二扩展已通过 hello/listAgents；140KiB 请求返回 PAYLOAD_TOO_LARGE；packed wait/resume/followUp/reattach 缺失 run 均 RUN_NOT_FOUND；packed spawn→wait→followUp→wait 成功；同 requestId 两次 spawn 返回同一 runId；resume 非 packed 路径成功（cancel→wait→resume→succeeded）；test provider/model 显式写入 detached manifest；调试扩展 resume 成功；packed resume 成功（Node host，cancel→wait→resume→succeeded）；packed reattach 同 host 为 no-op，已标 INVALID；新 host 干净 reattach：running/error=null/endedAt=null→cancel→cancelled；packed 旧 epoch mutating 请求 STALE_EPOCH；packed spawnMany 2 runs succeeded；packed reuse/steer 成功；host keepalive 修复 exit 13；3 轮 session dispose 后 active resources 为空；skills 全部 optional；许可证缺失已由用户接受为残余风险；P007Reviewer3 PASS| P007Reviewer3 pass |核心 skill 许可证缺失为用户已接受残余；发布前另行许可审查| — |
| P0-08 | passed | 主会话 | — | — | `docs/evidence/p0-08/2026-11-30-editor-ready-30pairs-final.md` | 全部测量门禁 PASS；预算 frozen:true；30 对/并发 5×/100 串行/2h faux+1h luna clean/token/active HUD/render 组件体 | P008Review pass | daily 配对为不同 task shape，不作为 500 token gate | — |

## 3. P1

| task | status | 说明 |
|---|---|---|
| P1-01 | passed | strict 0 errors；frozen schema 快照；CI；clean pack；P1CloseReviewer PASS |
| P1-02 | passed | tools 必填、legacy 字段解析、trust/unknown 拒绝；P1CloseReviewer PASS |
| P1-03 | passed | 7 角色范围签收；snapshot 冻结；零工具；extensions loader PASS；F45 model action 冻结 |
| P1-04 | passed | dry-run + doctor PASS；defaultContext fresh 接受；7 角色 effective 配置用户签收 |

## 8. P6

| task | status | 说明 |
|---|---|---|
| P6-01 | passed | 独立安全 Reviewer PASS（aaeff77）；非阻断 follow-up 已记录 |
| P6-02 | passed | 冻结预算 + 当前并发清理 smoke；2h/luna/30-pair 复用 P0-08 |
| P6-03 | passed | typecheck/test/build/pack clean install 切片通过 |
| P6-04 | passed | 隔离试用通过；用户签收生产切换；旧候选/0.90 备份保留 |
| P6-05 | passed | README/CHANGELOG/schema/compatibility 完成；最终 Reviewer PASS |

## 7. P5

| task | status | 说明 |
|---|---|---|
| P5-01 | passed | 核心 Superpowers skills vendor + MIT + NOTICE；bootstrap/执行型入口未引入；资源测试通过 |
| P5-02 | passed | reviewer/evidence-auditor/oracle builtins + review schema；用户覆盖与测试通过 |
| P5-03 | passed | gpt-6-luna 真实 TDD + plan + fresh reviewer 任务 PASS |
| P5-04 | passed | SDD store/coordinator/chain/CLI/review package/skill 与 F36 fixture 已完成；G5 仍待 G4 |

## 6. P4

| task | status | 说明 |
|---|---|---|
| P4-01 | passed | worktree/lease、spawn 接入、lease 释放、worktree 内真实 write/edit 均完成 |
| P4-02 | blocked | spawn=0 已验；R2/R3 需 Pi 上游 pre-spawn AbortSignal/身份复核，见 `docs/upstream/2026-12-02-pi-pre-spawn-abort.md` |
| P4-03 | passed | card/HUD/Inspector/dashboard、PTY 宽度/ANSI、真实 TUI cancel/steer/resume、断线由 transport 覆盖 |
| P4-04 | passed | pi-tool-ui+TODO/Prompt/Hashline+Compressor 组合加载；pi-ui 0.5.0/0.9.3 混合共存已验 |
| P4-05 | passed | 全控制方法含 confirmCleanup；owner/epoch/dedupe 已测；真实第二扩展 hello 已验 |

## 5. P3

| task | status | 说明 |
|---|---|---|
| P3-01 | passed | unknown reattach 不再误判 interrupted；manifest/identity 缺失也归 unknown |
| P3-02 | passed | abort 拒绝/槽位释放/starting deadline/晚到 handle 已修并有回归测试 |
| P3-03 | passed | runId/attempt 快照、cleanup confirmed 门禁与持久化回滚、command once 已修；旧 attempt 查询归 P4/历史增强 |
| P3-04 | passed | pagination/trim payload/owner-session-branch 祖先过滤/控制校验/reuse owner 已修 |

## 4. P2

| task | status | 说明 |
|---|---|---|
| P2-01 | passed | 本地准入/容量/dedup/store PASS；workspace 属 P4-01 |
| P2-02 | passed | shared executor/transport PASS；parallel bash 闸门与 foreground abort 已修并复审 |
| P2-03 | passed | 单终态/usage/持久化失败已接入生产；cancelled adopt 归 P3 |
| P2-04 | passed | 启动窗口/已 abort/parallel foreground 已修并复审 |

## 3. P0-A 已完成产物

| 产物 | 状态 | 证据 |
|---|---|---|
| v1.1/v1.2/v1.3 归档与 SHA256 | 完成 | `docs/pi-subagents/archive/SHA256SUMS` |
| v1.0 与 audit 缺失登记 | 完成 | `*.absent.md` |
| 旧 native runtime 设计/计划归档 | 完成 | `archive/legacy-native-runtime/`，来自 dotfiles `c7fc5a11` |
| 兼容性基线 | 完成（部分门禁） | `docs/compatibility.md` |
| 10 overrides / 7 agents 有效配置 | 完成（静态） | `docs/migration-effective.json`、`docs/migration-report.md` |
| SDD/workflow/chain 清单 | 完成（静态 + 24 测试） | `docs/migration-report.md` §5、`docs/evidence/p0-a/sdd-*.txt` |
| ADR-000 草案 | 完成（用户未决定） | `docs/adr/ADR-000-build-vs-adopt.md` |
| 决策日志 U01–U08 | 完成（全部 pending） | `docs/decisions.md` |
| 本机实际调用统计 | 完成 | `docs/evidence/p0-a/2026-11-27-p0-a-inventory.md` §5 |

## 4. 截至当前的硬阻断

1. **版本漂移**：默认 `pi` 为 1.6.0；已决定固定 1.6.1。
2. **Gate 漂移**：实际 0.2.0；已决定用 latest 0.2.0 验证 1.6.1，没有更新版本。
3. **UI 漂移**：顶层 pi-ui 0.5.0；已决定以最新 0.9.0 为基线；ToolCard/OutputBlock 在 0.9.0 已存在；pi-tool-ui 1.2.3 peer 固定 1.6.0，与 1.6.1 冲突待验。
4. **角色迁移未冻结**：10/10 角色有未关闭差异；U04 已选择受控降级（去掉非原生工具、oracle 改 fresh）。
5. **U01–U08**：U01/U02/U03/U04/U05/U06/U08 已决定；U07 留待 P0-F。
6. **P0 预算**：已确认 28 小时。

## 5. 下一步

1. P0-B：固定 1.6.1，执行 `createAgentSession` + 资源隔离 + 工具/callable + pre-dispatch + native resume/steer 最小探针。
2. P0-C：pack + detached/foreground 最小 executor + UDS/锁/identity。
3. P0-D/E：Gate 0.2.0 对 1.6.1、PTY、pi-ui 0.9.0 与 SDD 工作树。
4. 每项真实探针附原始命令/输出与独立 Reviewer verdict；不得先写 pass。

## 6. 产品 runtime（partial）

| 项 | 状态 | 证据 |
|---|---|---|
| agent 定义 | 可用（旧 frontmatter 子集） | `docs/evidence/p0-runtime/2026-11-28-runtime-core.md` |
| foreground/background | 可用（background detached 子进程） | `docs/evidence/p0-runtime/2026-11-28-detached-resume.md` |
| queue/cancel/steer/wait/status | 可用 | 同上 |
| 快照/中断恢复 | 可用（采纳终态结果；不重连活 runner） | 同上 |
| bash | 仅 Gate 加载验证后允许 | 同上 |
| reattach | 可用（PID/start/lease/UDS） | `docs/evidence/p0-runtime/2026-11-28-reattach.md` |
| follow-up/reuse | 可用 | `docs/evidence/p0-runtime/2026-11-28-follow-up-reuse.md` |
| parallel | 可用（最多 4，read-only 工具判定） | `docs/evidence/p0-runtime/2026-11-28-parallel.md` |
| agent overrides/skills | 可用（required only） | `docs/evidence/p0-runtime/2026-11-28-overrides-skills.md` |
| context inheritance | 可用（project trust gated） | `docs/evidence/p0-runtime/2026-11-28-inherit-context.md` |
| model profiles/scope | 可用（allow 交集） | `docs/evidence/p0-runtime/2026-11-28-model-profiles-scope.md` |
| structured output | 可用（严格 JSON + schema） | `docs/evidence/p0-runtime/2026-11-28-structured-output.md` |
| optional skills | 可用（metadata-only，需 read） | `docs/evidence/p0-runtime/2026-11-28-optional-skills.md` |
| HUD | 可用（active runs，belowEditor；<48 列单行；20x40 实测） | `docs/evidence/p0-runtime/2026-11-28-hud-below-editor.md` |
| Inspector/tool-card | 可用 | `docs/evidence/p0-runtime/2026-11-28-inspector-tool-card.md` |
| live-refresh Inspector | 可用（1s polling） | `docs/evidence/p0-runtime/2026-11-28-inspector-live.md` |
| scroll/search | 可用（键盘，case-insensitive） | `docs/evidence/p0-runtime/2026-11-28-inspector-scroll-search.md` |
| search highlight | 可用（inverse） | `docs/evidence/p0-runtime/2026-11-28-inspector-highlight.md` |
| rich Inspector/tool-card | 可用 | `docs/evidence/p0-runtime/2026-11-28-rich-ui.md` |
| history/cancel/steer | 可用 | `docs/evidence/p0-runtime/2026-11-28-run-commands.md` |
| two-pane dashboard | 可用 | `docs/evidence/p0-runtime/2026-11-28-dashboard.md` |
| dashboard cancel/steer | 可用 | `docs/evidence/p0-runtime/2026-11-28-dashboard.md` |
| configurable highlight | 可用（inverse/bold/underline） | `docs/evidence/p0-runtime/2026-11-28-configurable-highlight.md` |
| dashboard colors/sort | 可用（Theme token + 3 种排序） | `docs/evidence/p0-runtime/2026-11-28-dashboard-colors.md` |
| 真实付费 smoke | 可用（luna） | `docs/evidence/p0-runtime/2026-11-28-real-paid.md` |
| resume | 可用（native session 新 attempt） | 同上 |
| 进程树清理 | 可用（TERM 500ms → KILL）；cancel + 自然完成孤儿实测 | `docs/evidence/p0-runtime/2026-11-28-process-tree.md` |
| 取消 sessionPath | 可用（取消后可 resume） | `docs/evidence/p0-a/2026-11-28-pi161-cancel-resume.md` |
| 启动期取消 | 可用（cancelling 回执；迟到 handle 立即 abort） | `docs/evidence/p0-runtime/2026-11-28-cancel-startup.md` |
| Pi 1.6.1 pinned | 可用（`.baseline/pi161`，4 个 PTY 探针 PASS） | `docs/evidence/p0-a/2026-11-28-pi-1.6.1-pinned.md` |
| 全量测试 | 127/127 pass | `docs/evidence/p0-runtime/cancel-startup-tests-2026-11-28.txt` |
