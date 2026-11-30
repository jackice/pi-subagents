# P0-05 parent TUI / headless A-B

- 日期：2026-11-30
- 状态：**PASS**
- 探针：
  - TUI：`probes/p0-gate/user_bash_pty_probe.py`
  - headless：`probes/p0-gate/parent_ab_headless.mjs`

## 同一危险命令

```text
rm -rf <canary-dir>
```

Gate 0.2.0 + Pi 1.6.1；canary 文件位于目标目录内。

## A — 父 TUI

| 项 | 结果 |
|---|---|
| 输入 | `!rm -rf <canary-dir>` |
| 审批框 | `Allow once` / `Deny` |
| 操作 | Esc deny |
| canary | 存活 |
| exit | 0 |

## B — headless

| 项 | 结果 |
|---|---|
| tool result | `Blocked by approval gate (deny); command was not executed.` |
| isError | true |
| events | tool_execution_start/end |
| canary | 存活 |

## 对比

| 维度 | TUI | headless |
|---|---|---|
| 决策 | deny | deny |
| 命令实际执行 | 否 | 否 |
| canary | 存活 | 存活 |
| 挂起 | 无 | 无 |

父 TUI 策略未退化，headless 与父路径均 fail closed。

证据：

- `parent-tui-ab-2026-11-30.json`
- `parent-headless-ab-2026-11-30.json`
