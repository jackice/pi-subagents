# 多栏 Dashboard

- 日期：2026-11-28
- 范围：两栏 run dashboard
- 状态：可用

## 实现

| 区域 | 内容 |
|---|---|
| 左栏 | runs 列表：8 位 runId、agent、状态图标/state；当前选中 `>` |
| 右栏 | 选中 run 的 Inspector 字段 |
| 导航 | ↑/↓ 或 j/k；PgUp/PgDn；Tab 切换左右 |
| 过滤 | `/` 输入，Enter 应用，Esc 清除 |
| 关闭 | `q` / Esc / 双击 Esc |
| 刷新 | 1s live refresh |
| 视口 | terminal rows - 6 |
| 空状态 | `No runs.` |

## 验证

| 检查 | 结果 |
|---|---|
| dashboard 单测 | 2/2 pass |
| 真实 TUI dashboard | PASS，两栏渲染、q 关闭、退出 0 |
| 全量测试 | **117/117 pass** |
| 生产包 | 43.1 KB；`subagent tool: active` |

证据：

- `dashboard-tests-2026-11-28.txt`
- `real-dashboard-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-dashboard-install-pty.json`

## 限制

- 只读；不能在 dashboard 内 cancel/steer。
- 无鼠标、水平滚动、列排序。
- 左栏固定 32% 宽（20–42 列）；右栏 word-wrap。
