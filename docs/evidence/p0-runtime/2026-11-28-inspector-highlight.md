# Inspector 搜索高亮

- 日期：2026-11-28
- 范围：大小写不敏感搜索命中高亮
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| 高亮 | 用 Theme `inverse()` 包裹每个命中；无 theme 时回退 SGR `\x1b[7m` |
| 范围 | 只高亮过滤后的正文行，不处理 header/footer |
| 多次命中 | 单行全部命中都高亮 |
| 过滤 | 仍为大小写不敏感；高亮与过滤使用同一 query |
| live | 1s 刷新后重新应用 query 与高亮 |

## 验证

| 检查 | 结果 |
|---|---|
| 多命中高亮 unit | PASS |
| 全量测试 | **112/112 pass** |
| PTY raw ANSI | 观察到 6 个 `\x1b[7m` inverse 标记与 `[filter: result]` |
| 生产包 | 40.6 KB；`subagent tool: active` |

证据：

- `inspector-highlight-tests-2026-11-28.txt`
- `inspector-highlight-pty-2026-11-28.txt`
- `../p0-pack/2026-11-28-inspector-highlight-install-pty.json`

## 限制

- 高亮使用 inverse，不可自定义颜色。
- 当前 PTY 探针在关闭阶段超时，未作为 pass 结论；ANSI 标记来自真实 raw log。
- 无正则/大小写切换/全词匹配。
