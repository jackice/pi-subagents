# Inspector 与 tool-card UI

- 日期：2026-11-28
- 范围：自定义 Inspector overlay、subagent 工具卡片
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| Inspector | `ctx.ui.custom` overlay；Esc 关闭；显示 launch doctor 报告或 runtime run 字段 |
| Runtime inspect | `/subagents inspect` 合并 runtime runs 与 launch runs；`--launch` / runId 仍可用 |
| Tool-card | `renderCall` 显示 action/agent；`renderResult` 显示 run 状态、last tool、output/structured/error；expand 展开更多行 |
| Batch card | 显示 run 数量与逐项状态 |
| 来源 | 无额外 TUI 依赖；实现最小 Component 接口 |

## 验证

| 检查 | 结果 |
|---|---|
| Inspector overlay PTY | PASS，Esc 关闭，报告内容可见 |
| Inspector 格式化 | 2/2 unit pass |
| Tool-card | 2/2 unit pass |
| 全量测试 | **108/108 pass** |
| 生产包 | 37.1 KB；`subagent tool: active` |

证据：

- `inspector-overlay-pty-2026-11-28.json`
- `inspector-tool-card-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-inspector-tool-card-install-pty.json`

## 限制

- Tool-card 视觉未在真实 subagent tool call 中 PTY 验证；只有 unit render。
- Inspector 无滚动/搜索/实时刷新；打开时是快照。
- 没有独立 Inspector 快捷键或 tool-card 折叠状态持久化。
