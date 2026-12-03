# resize + TODO/Prompt 混装验收（2026-12-03）

真实 packed 安装 + Pi 1.7.0 TUI + `@jackice/pi-session-todo` + Subagents packed bundle；
faux provider，无付费模型。

## 场景

1. 主会话先 `session_todo init` 创建 2 个任务；
2. 前台 `task.run` 完成 2 个成员；
3. tmux 依次 resize 到 120x32、80x24、40x12、240x60，再回到 120x32；
4. 在 120x32 与 40x12 分别输入 `PROMPT_OK` / `NARROW_PROMPT`，确认输入框仍可接收文本。

## 结果

| 尺寸 | Task 卡片 | TODO | 输入框 |
|---|---|---|---|
| 120x32 | 单卡，`2/2 finished` | 完整 3 行（Session TODO + phase + 2 tasks） | `PROMPT_OK` 可见 |
| 80x24 | 单卡 | 完整 3 行 | 正常 |
| 40x12 | 紧凑单卡（无边框溢出） | 压缩为 header + `…` | `NARROW_PROMPT` 可见 |
| 240x60 | 单卡，宽度预算正确 | 完整 3 行 | 正常 |
| back 120x32 | 恢复原布局 | 完整 3 行 | 正常 |

TODO 位于输入框上方，Task 卡片在会话区，输入框和底部状态栏保持可见；没有重复卡片或 TODO 覆盖输入框。

证据：同目录 `*.txt`。
