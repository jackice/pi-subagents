# 最终确认请求（候选见最新 commit）

> 目标：请只读确认三轮复查的**代码阻断是否已全部关闭**；环境门禁（CI/PTY/Skill）仍为 pending，不在本次代码确认范围。

## 修复清单（三轮累计）

| 来源 | 条目 | 证据 |
|---|---|---|
| 第一轮质量审查 12 条 | owner/branch、createMany 策略、启动前持久化、释放重试、reattach 接管、损坏槽、跨进程终态、admission 快照、SDD 先占用、confirmCleanup 释放、result envelope、Git 根 | 各条均有 `[Txx]` 回归 |
| 第二轮 N1/N2 | admission 重放校验 owner+digest；facade resume 派生 key/重放优先 | T67 |
| 第三轮 B1–B6 | 确认清理重试、恢复 nonce、重放摘要/owner/branch、不可变 resume 摘要+attempt 一致、恢复成员 owner、槽文件名占用 | T02/T04/T08/T66/T67 |
| 规格审查 | facade/SDD/task/createMany/`resume` 全部 admission 单入口；T11/T13/T14/T15/T17/T74 标记 | `verify:release` |

## 最新门禁

`bun run verify:release` → `pass:true`；320 tests / 0 fail / 0 skipped；158 mandatory；tarball `6b469362…`；报告 `docs/hardening/evidence/h5/release-report-final4.json`。

## 请确认

1. 三轮列出的代码阻断是否均已关闭（只核对增量，不重审无关代码）；
2. 是否存在新的 P1（限 3 条以内）；
3. 明确“代码层可进入发布流程，但仍受环境门禁阻断”是否成立。

## 第四轮确认后的增量修复

- B7（facade `spawn/spawnMany` 重放未校验 branch）：已修，admission owner.branchId 与当前 leaf 不符 → `FORBIDDEN`，新增回归测试；门禁 321 tests / 159 mandatory。

## 报告 commit 口径说明

`release-report.json` 记录的是**门禁运行时的代码提交**；记录该报告的文档提交必然在其之后，因此报告 commit 不会等于文档 HEAD。判定方法：用报告 commit 作为 `git rev-parse` 的代码基线，确认其后只有 docs/evidence 提交（`git diff <report-commit>..HEAD --stat` 仅 docs）。

## 仍未完成（非代码）

CI 首跑、T49/T52/T60/T72 真实 PTY/性能、T29/T47/T73 用户 Skill 演练与迁移、Gate registry 复验、用户签收与生产替换。
