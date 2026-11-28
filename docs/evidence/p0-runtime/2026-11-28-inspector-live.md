# Live-refresh Inspector

- 日期：2026-11-28
- 范围：Inspector overlay 每秒重新读取数据
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| 数据源 | `showInspector` 接受静态数组或 loader 函数 |
| 刷新 | 每秒 `tui.requestRender()`；每次 render 重新调用 loader |
| runtime | 重新读取 service.get(runId)，显示最新 state/tool/output |
| launch | 重新读取 launch/doctor/events 文件 |
| 清理 | Esc 关闭、dispose 时 clearInterval |
| 帧提示 | 底部 `Esc close · live` |

## 验证

| 检查 | 结果 |
|---|---|
| 每次 render 重新读数据 | PASS |
| Inspector overlay Esc | PASS |
| PTY live mutation | PASS：新增 event 后出现 `#3 tool_end` |
| 全量测试 | **109/109 pass** |
| 生产包 | 37.4 KB；`subagent tool: active` |

证据：

- `inspector-live-tests-2026-11-28.txt`
- `inspector-live-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-inspector-live-install-pty.json`

## 限制

- 1 秒轮询，不是事件推送；最多 1Hz。
- 无滚动/搜索；长报告会依赖 overlay 裁剪。
- runtime loader 只读当前进程 service；其他进程 run 需依赖 reattach 状态。
