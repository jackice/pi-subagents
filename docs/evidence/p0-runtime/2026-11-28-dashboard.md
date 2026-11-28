# 多栏 Dashboard（含 cancel/steer）

- 日期：2026-11-28
- 范围：两栏 run dashboard + 内嵌操作
- 状态：可用

## 实现

| 区域 | 内容 |
|---|---|
| 左栏 | runId、agent、状态图标/state；选中 `>` |
| 右栏 | 选中 run 的 Inspector 字段 |
| 导航 | ↑/↓ 或 j/k；PgUp/PgDn；Tab |
| 过滤 | `/` 输入，Enter 应用，Esc 清除 |
| cancel | `c` → 内嵌 `y confirm`；调用 service.cancel |
| steer | `s` → 输入消息；Enter 调用 service.steer |
| 状态行 | `cancelling…` / `cancel: cancelled` / `steer: steered` / 错误 |
| 关闭 | `q` / Esc / 双击 Esc |
| 刷新 | 1s live refresh |

## 验证

| 检查 | 结果 |
|---|---|
| dashboard 单测 | 3/3 pass（含 cancel/steer） |
| 真实 TUI dashboard | PASS，两栏渲染、q 关闭 |
| 真实产品 cancel/steer | PASS（独立 `/subagents cancel/steer` 流程） |
| 全量测试 | **118/118 pass** |
| 生产包 | 43.8 KB；`subagent tool: active` |

证据：

- `dashboard-tests-2026-11-28.txt`
- `real-dashboard-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-dashboard-install-pty.json`

## 限制

- Dashboard 内 cancel/steer 无真实慢速 run 的端到端 UI 证据；单测覆盖回调与确认/输入，服务路径由真实 `/subagents cancel/steer` 验证。
- 无鼠标、水平滚动、列排序。
- 左栏固定 32% 宽；右栏 word-wrap。
