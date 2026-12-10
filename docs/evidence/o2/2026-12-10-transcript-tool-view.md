# O2 Transcript 工具视觉证据

日期：2026-12-10
计划：`dotfiles/docs/pi-subagents/pi-subagents-ui-refinement-plan-v1.0.md` §5
范围：Q11–Q13。未进入 O3–O6；O3 的 4 个红测仍保留。

## 实现

- 新增 `src/ui/transcript-tool-view.ts`：每个工具一个公共 `ToolCard`，正文先由 `OutputBlock` 按真实内宽折行，再交给 `ToolCard` 绘制；未启用任何专用 Read/Write/Edit/Bash View。
- `hub.ts` 移除手拼 `╭─/│/╰─` 边框与逐行 `truncate`；工具卡按 `entry.key`（含 toolCallId）独立。
- 单工具展开：Transcript 中 `Tab` 选择工具、`Enter` 切换该卡；`Ctrl+O` 仍为整体展开。聚焦卡片使用 accent 边框，其他卡片不受影响。
- 缺失结果：运行中显示 `running; no output recorded yet`，已结束但无结果显示 `result unavailable in this transcript`，不把状态 glyph 当正文。
- `attempt-transcript.ts` 的 32KiB/64KiB 截断追加显式 `… (truncated at N bytes)`；行的 UI 安全上限由 `OutputBlock` 显示 `UI safety limit`。
- 所有正文经 pi-ui 公共 sanitize：ANSI/OSC/DCS/bidi 不进入渲染；`MarkdownView` 仅展示净化后的 HTML 原文。

## 验收

| ID | 断言 | 测试 |
|---|---|---|
| Q11 | 公共 ToolCard；同名并行工具按 ID 隔离；无真实 diff/exit 时 fallback | `[O2-Q11]`、`[O2-Q11/Q12]` |
| Q12 | 长命令/路径/CJK/emoji/代码/输出可读；32KiB/64KiB/行数 cap 明示；单工具展开 | `[O2-Q12]` ×4、`[O2-Q12/Q13]` |
| Q13 | Markdown/ANSI/OSC/DCS/bidi/异常路径模型字符串无注入；0–240 列；真实 read/write/edit/bash 记录 | `[O2-Q13]` ×3 |

## 验证结果

```bash
bun run typecheck   # 通过
bun run build       # 通过
PI_SUBAGENTS_TEST_HOOKS=1 node --test tests/unit/*.test.ts tests/integration/*.test.ts
```

- `tests 554 / pass 550 / fail 4 / skipped 0`
- 4 个失败仍是 O3 红测：`[O0-D04]`、`[O0-D05]`、`[O0-D06]`、`[O0-D14]`。
- O2 新增 9 个测试；全部通过。

性能（`bun scripts/perf-hub.mjs`，120×30、100 runs、240 entries，两轮）：

| 视图 | P50 | P95 |
|---|---:|---:|
| Runs | 0.234–0.240 | 0.387–0.422 |
| Transcript | 0.193–0.195 | 0.225–0.237 |

## 限制

- 未运行真实 Ghostty/tmux 视觉与 packed host；由 Q29/Q28 覆盖。
- 未启用专用 Read/Write/Edit/Bash View：当前 reader 只提供 args/result 字符串，不满足其数据契约。
- Transcript 的滚动锚点、分页、搜索仍由 O3/O4 处理。
