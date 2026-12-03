# 展开详情 / Dashboard / Inspector 键盘验收（2026-12-03）

真实 packed 安装 + Pi 1.7.0 TUI + tmux 120x32；faux provider，无付费模型。

| 操作 | 结果 | 证据 |
|---|---|---|
| 任务完成后 ctrl+o 展开 | 卡片展开，显示每个成员完整 `run`/`attempt`，不再显示 `… Expand for details` | `base.txt` / `expanded.txt` |
| 再次 ctrl+o 收起 | 回到折叠卡 | 脚本内完成 |
| `/subagents dashboard` | 打开双栏面板，选中行、详情列显示 `runId/attemptId` | `dashboard.txt` |
| Down/Down + Tab | 选择移动、焦点切到详情 | `dashboard-search.txt` |
| `/` + `oracle` + Enter | filter=oracle，列表收敛到 2 条 | `dashboard-search.txt` |
| Esc/Esc 关闭 | 回到主界面，无残留 overlay | 后续 Inspector 成功打开 |
| `/subagents history` | 打开 Inspector（2 lines） | `inspector.txt` |
| Down + `/` + `oracle` + Enter | `[filter: oracle]`，结果保持 2 条 | `inspector-search.txt` |
| Esc/Esc 关闭 | 回到主界面 | 后续 `/quit` 正常 |

同时新增展开详情内容：`run`/`attempt` 完整 ID 只在 expanded 卡片出现（`[T49]` 回归）。
