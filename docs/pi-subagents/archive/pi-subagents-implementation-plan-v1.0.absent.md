# 缺失原件登记：pi-subagents-implementation-plan-v1.0.md

- 状态：absent
- 登记日期：2026-11-27
- 预期路径：`dotfiles/docs/pi-subagents/pi-subagents-implementation-plan-v1.0.md`（或同名文件）
- 查找范围：
  - `/Users/jackice/dev/src/github.com/jackice` 全树（`fd -HI`）
  - `dotfiles` 工作树（含 `docs/`、`pi/.pi/`）
  - `dotfiles` Git 全历史：`git log --all -- '*pi-subagents-implementation-plan-v1.0*'`、`git rev-list --all --objects | grep -i pi-subagents`
- 结果：未找到工作树文件，Git 历史中也没有同名 blob。
- 原因：无法确定；可能从未落盘或被后续轮次覆盖前删除。
- 追溯替代：v1.3 文首取代表、§0 决策与 §13 审计矩阵中保留了 v1.0 的可验证等价摘要；本仓不伪造原文、commit 或 hash。
- 影响：历史审计证据缺失，不代替任何当前技术验收；P0 门禁仍按 v1.3 执行。
