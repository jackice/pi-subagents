# 实施状态

- 更新：2026-11-28
- 当前阶段：**P0 证据与最小产品 shell；完整 runtime 未实现**
- P0-A 基线提交：`e1e780d5f8918d0089f086b79456335da33046d6`（docs only）
- 生产状态：2026-11-28 经用户授权移除 `pi-subagents@0.90.0`；已安装候选 `0.0.0-p0.1`，`subagent` 工具 active。备份：`/Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339`。核心 runtime 可用；background detached、session resume、reattach/follow-up/reuse/parallel 可用；agent overrides/required skills/context inheritance/model profiles/scope/structured output/optional skills/HUD/Inspector/tool-card/live-refresh/scroll/search 可用；搜索高亮与 dashboard 颜色/排序可配置；进程树清理可用；真实付费 smoke 已通过 foreground/detached/follow-up/reuse/structured/parallel/resume/reattach/HUD/Inspector/steer/cancel/tool-card/cancel 孤儿清理/自然完成孤儿清理；deepseek-flash 与混合模型 parallel 通过。
- 状态值：pending / running / blocked / passed。本文不把文档完成当作 gate 通过。

## 1. 门禁总览

| Gate | 状态 | 说明 |
|---|---|---|
| G0-Core / R0 | blocked | P0-02/03 真实 SDK 与 pack 未执行 |
| G0-Detached | blocked | P0-04 未执行 |
| G0-Write/Bash | blocked | P0-05 未执行；Gate 实际 0.2.0 需重验 |
| G0-UI | blocked | P0-06 未执行 |
| G0-Resources | blocked | P0-07 静态部分已采集，运行/许可/模板未验 |
| G0-Control | blocked | P0-02/04/06 未执行 |
| G1 | pending | 依赖 G0-Core + Resources 与 U02 冻结 |
| G2–G6 | pending | 未开始 |

## 2. P0 任务

| taskId | status | owner | baseline commit | implementation commit | evidence | actual test results | reviewer | limitation | next action |
|---|---|---|---|---|---|---|---|---|---|
| P0-01 | running | 主会话 | dotfiles `fa6604e6` | `e1e780d5` | `docs/compatibility.md`、`docs/evidence/p0-a/2026-11-28-pi-1.6.1-pinned.md`、`docs/evidence/p0-a/2026-11-28-pi161-paid-orphan.md`、`docs/evidence/p0-a/2026-11-28-pi161-cancel-resume.md` | 版本/哈希/导出/包元数据已采集；SDD workflow 14 pass；pinned Pi 1.6.1；1.6.1 下 list/dashboard/history/doctor PTY PASS；真实付费自然完成/取消孤儿清理 PASS；follow-up/resume PASS；取消后 resume PASS；20x2 可用、10x2 上游限制 | 未指定 | A/C/D 隔离配置与性能基线未建；1.6.1 下 Gate/多栏组合未验 | 补 A/C/D 基线与隔离配置；1.6.1 下关键组合回归 |
| P0-02 | running | 主会话 | dotfiles `fa6604e6` | 探针提交 `8916285`、`a1b5a5a`（后续补 compaction） | `docs/evidence/p0-b/2026-11-28-p0-b-sdk-slice.md`、`docs/evidence/p0-b/2026-11-30-dispose-thinking.md`、`docs/evidence/p0-b/*.txt` | 真实 1.6.1 SDK：createAgentSession、资源隔离、精确工具、pre-dispatch block、reopen、steer、并发、扩展工具白名单、手动 compaction 均 PASS（faux provider）；dispose listener/资源循环 PASS；thinking requested/resolved/effective 可见性 PASS（faux） | 未指定 | 真实 provider/auth/dispose socket/cache timer 未验；非协作工具越过 dispose；thinking 仅 provider-neutral；`tool_execution_start` 在 block/未知工具仍触发；abort 慢流等待 5s | 补真实 provider/socket dispose、间接工具 canary、真实 thinking 映射；P0-C 验证 HTTP abort |
| P0-03 | running | 主会话 | dotfiles `fa6604e6` | 探针待提交（`probes/p0-c/`） | `docs/evidence/p0-c/2026-11-28-p0-c-foreground-detached.md`、`docs/evidence/p0-c/*.txt` | foreground / detached / packed 三路径 final/tool/events/usage 完全一致；pack 文件齐全；auth 为 `{}`；产品 shell tarball 解包安装/PTY 加载通过 | 未指定 | peer 是 symlink 非干净安装；入口是 node 非 Pi executable；无 claim/identity/UDS/abort/compaction | 补干净安装、真实入口、claim/identity；进入 P0-04 |
| P0-04 | running | 主会话 | dotfiles `fa6604e6` | 探针待提交 | `docs/evidence/p0-runtime/2026-11-28-command-journal.md`、`docs/evidence/p0-runtime/2026-11-28-launch-doctor.md`、`docs/evidence/p0-runtime/*.txt` | 真实 child session；durable journal；lease renewal/takeover；断线重试；持久事件；launch doctor；用户确认 cleanup；PTY F9 takeover；commandId 持久去重跨 runner 重启；accepted-only reconciliation（CLI + PTY F11 + 产品 `/subagents reconcile`）；只读 `/subagents doctor`；产品 `/subagents cleanup`（确认/释放 stale lease）；产品 `/subagents status`；产品 `/subagents inspect`（脱敏 result/事件）；产品 shell pack/解包安装；67 测试通过 | 未指定 | 无内核 peer credential、自动清理/接管处置、PID reuse kill proof、TERM/KILL 后代、跨 host | 补内核 peer/PID 证明；用户确认后清理策略 |
| P0-05 | running | 主会话 | dotfiles `fa6604e6` | 探针待提交（`probes/p0-gate/`） | `docs/evidence/p0-gate/2026-11-28-gate-headless.md`、`docs/evidence/p0-gate/2026-11-28-gate161-headless.md`、`docs/evidence/p0-gate/2026-11-28-gate161-user-bash.md`、`docs/evidence/p0-gate/2026-11-28-gate161-user-bash-allow-arm.md`、`docs/evidence/p0-gate/2026-11-28-real-bash-cancel-cleanup.md`、`*.txt` | Gate 0.2.0 显式加载；Pi 1.6.1 + Gate 0.2.0：safe 执行、rm deny/canary、uv guard、`!` Esc deny 全部 PASS；已派发无害 Bash 取消后无 canary/残留进程 | 未指定 | R2/R3 精确 fsAccess 窗口、user_bash timeout、TERM/KILL 后代、pending 资源、父 TUI A/B 未验 | 补竞态与后代清理；与父 Gate A/B |
| P0-06 | running | 主会话 | dotfiles `fa6604e6` | 探针待提交 | `docs/evidence/p0-pty/2026-11-28-pty-ui-hooks.md`、`docs/evidence/p0-runtime/2026-11-28-pi161-narrow-dashboard.md`、`*.txt` | 真实 PTY：UDS runner；事件流/watermark/强制断线重连；F7 doctor、F8 cleanup、F9 takeover、F10 drop；commandId 重试/持久去重；HUD/Inspector；stop/steer/Esc；1.6.1 20x40 单栏 dashboard PASS | 未指定 | 无内核 peer；10x2 上游限制；20x2 高度不足；组合回归未验 | 补内核 peer 与组合回归 |
| P0-07 | running | 主会话 | dotfiles `fa6604e6` | 探针待提交（`probes/p0-api/`） | `docs/evidence/p0-api/2026-11-28-event-bus.md`、`docs/evidence/p0-api/*.txt` | 同 session 双扩展 request/reply；session 隔离；抛错 subscriber 不阻断后续 | 未指定 | 未实现 `jackice:subagents:v1:*`、schema/版本/128KiB/epoch/远程 wait/pack peer | P1/P4 实现 facade；补 pack 第二扩展 |
| P0-08 | blocked | 主会话 | — | — | `docs/evidence/p0-08/2026-11-30-editor-ready-30pairs-final.md` | 最终 editor-ready 30 对；绝对门槛 270/295；并发每档 5 次：ready 333/382/470ms，cleanup lease/socket/fd 0；P008Review 第5次 blocked，100 串行 PASS（100/100，331/355ms）；2h clean abort PASS（7,504,721ms，12 点，abort 后 lease 0/无残留）；token +262/PASS、PTY 重绘 0.6/0.2Hz、首帧 54.6ms；真实 TUI overlay card 0.027ms / inspector 0.202ms（组件体口径；外层 shell/终端 paint 不在 gate） | P008Review blocked | UDS socket 1/2/4→0；token pure-UI 0/0 PASS；active HUD 0.1Hz PASS；background ready 已修复；real-model luna 1h clean abort PASS；daily quality-reviewer PASS；active HUD 0.1Hz；预算未冻结 | 补剩余证据并复审 | | 冻结预算与采样方法；补 C 与正式比较 |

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
