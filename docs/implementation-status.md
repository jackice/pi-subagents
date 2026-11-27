# 实施状态

- 更新：2026-11-27
- 当前阶段：**P0-A 证据登记与决策准备**
- P0-A 基线提交：`e1e780d5f8918d0089f086b79456335da33046d6`（docs only）
- 生产状态：仍使用 `pi-subagents@0.90.0`；本仓没有运行时代码，未替换生产。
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
| P0-01 | blocked | 主会话 | dotfiles `fa6604e6` | `e1e780d5` | `docs/compatibility.md`、`docs/evidence/p0-a/2026-11-27-p0-a-inventory.md` | 版本/哈希/导出/包元数据已采集；SDD workflow 14 pass | 未指定 | Pi 默认 PATH 为 1.6.0，基线为 1.6.1；Gate 0.2.0；A/B/C/D 隔离配置未建 | 固定 Pi 1.6.1 executable；补 A/C/D 基线与隔离配置 |
| P0-02 | pending | 待派发 | — | — | — | 未执行 | — | SDK/资源/工具/pre-dispatch/resume/steer 全部未证 | P0-B |
| P0-03 | pending | 待派发 | — | — | — | 未执行 | — | pack runner/loader/auth 未证 | P0-C |
| P0-04 | pending | 待派发 | — | — | — | 未执行 | — | UDS/锁/claim/identity/父崩溃未证 | P0-C |
| P0-05 | pending | 待派发 | — | — | — | 未执行 | — | Gate headless/R2/R3/取消清理未证 | P0-D |
| P0-06 | pending | 待派发 | — | — | — | 未执行 | — | PTY/HUD/Inspector/Esc 未证 | P0-E |
| P0-07 | blocked | 主会话 | 同上 | 同上 | `docs/migration-report.md` §7、`docs/compatibility.md` §4 | 技能路径/哈希已采集；未做真实第二扩展调用/许可审计 | 未指定 | 仅静态资源清单 | P0-E 补 API/资源/许可 |
| P0-08 | pending | 待派发 | — | — | — | 未执行 | — | A/C/D 基线与性能预算未冻结 | P0-F |

## 3. P0-A 已完成产物

| 产物 | 状态 | 证据 |
|---|---|---|
| v1.1/v1.2/v1.3 归档与 SHA256 | 完成 | `docs/pi-subagents/archive/SHA256SUMS` |
| v1.0 与 audit 缺失登记 | 完成 | `*.absent.md` |
| 旧 native runtime 设计/计划归档 | 完成 | `archive/legacy-native-runtime/`，来自 dotfiles `c7fc5a11` |
| 兼容性基线 | 完成（部分门禁） | `docs/compatibility.md` |
| 10 overrides / 7 agents 有效配置 | 完成（静态） | `docs/migration-effective.json`、`docs/migration-report.md` |
| SDD/workflow/chain 清单 | 完成（静态 + 14 测试） | `docs/migration-report.md` §5、`docs/evidence/p0-a/sdd-workflow-test-2026-11-27.txt` |
| ADR-000 草案 | 完成（用户未决定） | `docs/adr/ADR-000-build-vs-adopt.md` |
| 决策日志 U01–U08 | 完成（全部 pending） | `docs/decisions.md` |
| 本机实际调用统计 | 完成 | `docs/evidence/p0-a/2026-11-27-p0-a-inventory.md` §5 |

## 4. 截至当前的硬阻断

1. **版本漂移**：默认 `pi` 为 1.6.0；v1.3 基线 1.6.1。
2. **Gate 漂移**：实际 0.2.0；基线 0.1.6。
3. **UI 漂移**：pi-ui 0.5.0；计划固定 0.5.1；ToolCard/OutputBlock 不存在。
4. **角色迁移未冻结**：10/10 角色有未关闭差异；见 `migration-report.md` §4。
5. **U01–U08 全部未获用户决定**。
6. **P0 预算未确认**。

## 5. 下一步

1. 用户确认 U01–U08、P0 预算、Pi/Gate/UI 版本冻结。
2. P0-B：固定 1.6.1，执行 `createAgentSession` + 资源隔离 + 工具/callable + pre-dispatch + native resume/steer 最小探针。
3. P0-C：pack + detached/foreground 最小 executor + UDS/锁/identity。
4. P0-D/E：Gate headless、PTY、SDD 工作树。
5. 每项真实探针附原始命令/输出与独立 Reviewer verdict；不得先写 pass。
