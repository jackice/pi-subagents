# H4 规格审查

日期：2026-12-09。审查者：独立只读 reviewer（`H4SpecReview`）。依据：计划 v1.1 §7.1 U01–U22、§9 DoD、`acceptance.json`、`release-report.json`、测试与门禁实现。

## 结论

初次审查 **FAIL**，共 10 项阻断。修复后复核项见下表；剩余为明确 PENDING（需用户 GUI 会话/授权）。

| # | 阻断 | 处理 | 状态 |
|---|---|---|---|
| 1 | `installEligible` 与 `releasePass` 被阶段 pending 互相污染 | 跨阶段项改为跳过；installEligible 只消费 preinstall，releasePass 只消费 postinstall | 已修复，`[U21]` 阶段隔离测试覆盖 |
| 2 | postinstall 阶段失败仍可能 exit 0 | `verifyRelease` 按 `stage` 选择 `installEligible` 或 `releasePass` 决定 pass/退出码 | 已修复 |
| 3 | U06/U11、T74/U20/U22 重复测试名导致清单永久失败 | 唯一性约束限定在同一 requirement；U11 改用自己的 query/status 测试 | 已修复，真实清单 `validateManifest` 返回 `[]` |
| 4 | U20.host-matrix 哈希过期、报告缺 `dirty` | 重采证据并重新计算哈希；报告新增 `dirty`，完整模式要求干净工作树（仅忽略生成的 release-report） | 已修复 |
| 5 | 人工证据无哈希时任意非空文件可通过 | 清单要求 `sha256`；存在但无哈希 → 失败；GUI/postinstall 未生成前显式 `allowMissingEvidence` 记 pending | 已修复 |
| 6 | 候选未绑定当前源码 | `--full` 解包候选并与本地 build 的 `bundle/*.js` 逐文件比对；脏树拒绝 | 已修复 |
| 7 | U17 映射到 HUD 生命周期，缺后台冻结与 abort 语义 | 新增 `[U17] background receipts freeze...`、`[U17] foreground abort...`；HUD 生命周期归入 U18 | 已修复 |
| 8 | U20 用 fixture PTY 冒充真实 host；四视图尺寸不足 | U20 自动项只保留结构断言；真实 host 补 5 尺寸 Task、3 尺寸 Dashboard、2 尺寸 Inspector、100×34 HUD | 已修复（Ghostty 仍 PENDING） |
| 9 | U10/U11/U14 子项不足 | U10 加 240 列；U11 加 list/status/wait/admitted/unavailable/error 形状；U14 加 4 成员倒序与初始快照 | 已修复 |
| 10 | 缺 spec-review.md / quality-review.md | 本文件与 `quality-review.md`；`handoff.md` 同步 | 已修复 |

## 剩余 PENDING

- `U20.ghostty-visual`：需在用户 Ghostty 会话采集 Catppuccin 真实截图并检查中文 IME；当前 `installEligible=false`。
- `U22.postinstall`：生产安装与安装后 smoke 需用户授权；未执行。

SPEC（自动门禁部分）：PASS；完整 H4：PENDING（上述两项）。
