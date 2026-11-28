# Pi 1.6.1 窄宽 Dashboard

- 日期：2026-11-28
- 尺寸：20x40
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- 结论：**20 列单栏 fallback PASS**；10x2 仍受上游启动布局限制

## 1. 实现

`showDashboard` 在 `width < 64` 时：

- 只渲染当前 pane（runs 或 details），不画两栏分隔；
- 列表/详情宽度限制到终端宽度；
- header/footer 截断到宽度；
- Tab 仍切换 runs/details。

## 2. 验证

| 检查 | 结果 |
|---|---|
| 窄宽单栏单测 | PASS：所有行 ≤20 列，Tab 显示 `state:`，无 ` │ ` |
| 真实 PTY 20x40 | PASS：识别 `↑/↓` footer，打开/Enter/q/退出 0 |
| 全量测试 | **125/125 pass** |
| 生产包 | 46.7 KB，4 文件，`subagent tool: active` |

证据：

- `narrow-dashboard-tests-2026-11-28.txt`
- `real-dashboard-20x40-2026-11-28.json`
- `../p0-pack/2026-11-28-narrow-dashboard-install-pty.json`

## 3. 限制

- 10x2 仍无法进入 Pi 可用 UI；这是上游启动帮助/主题错误占满屏幕，不是 dashboard 崩溃。
- 20x2 高度不足，未测完整 dashboard 操作；20x40 已通过。
- 窄宽下 header/footer 会被截断，长 run 字段可能不可见；未做水平滚动。
