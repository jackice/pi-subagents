# Inspector 滚动与搜索

- 日期：2026-11-28
- 范围：Inspector overlay 键盘滚动、过滤
- 状态：可用

## 实现

| 操作 | 行为 |
|---|---|
| ↑/↓ | 逐行滚动 |
| PgUp/PgDn | 10 行滚动 |
| Home/End | 首/尾 |
| `/` | 进入搜索输入 |
| 输入 + Enter | 应用大小写不敏感过滤 |
| Esc（搜索中） | 清除搜索 |
| 双击 Esc | 关闭 overlay |
| 视口 | `terminal.rows - 6`，最少 5 行 |
| 刷新 | 继续 1s live reload |

## 验证

| 检查 | 结果 |
|---|---|
| 滚动/过滤 unit | PASS |
| PTY 搜索 | Overlay 显示 `[filter: result]`，退出 0 |
| 全量测试 | **110/110 pass** |
| 生产包 | 38.0 KB；`subagent tool: active` |

证据：

- `inspector-scroll-search-tests-2026-11-28.txt`
- `inspector-search-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-inspector-scroll-search-install-pty.json`

## 限制

- 无正则/大小写切换/高亮。
- 无鼠标滚动；只键盘。
- 长行按终端宽度裁剪，不横向滚动。
- 搜索过滤当前 loader 快照；1s 刷新后重新应用。
