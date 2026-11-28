# Gate 0.2.0 + Pi 1.6.1 user_bash

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- Gate：`/tmp/p0-gate161/node_modules/@jackice/pi-approval-gate`（0.2.0 + SDK 1.6.1）
- 探针：`probes/p0-gate/user_bash_pty_probe.py`
- 结论：**`!` 危险命令默认/取消路径 deny，canary 存活**

## 1. 场景

- 真实 TUI 输入 `!rm -rf <canary-dir>`；
- Gate 弹出 native 危险命令框：`Risk: HIGH`、`critical pattern detected`；
- 探针发送 Esc；
- 输出：`Blocked by approval gate (deny); command was not executed.`；
- canary 文件仍存在。

## 2. 结果

| 检查 | 结果 |
|---|---|
| 审批框出现 | PASS（Allow once / Deny / HIGH） |
| Esc 取消 | PASS |
| 命令执行 | 0（deny） |
| canary | 存活 |
| 退出 | 0 |

原始：`gate161-user-bash-2026-11-28.json`。

## 3. 未完成

- 未测 Allow once 正向路径、arm 窗口、超时后 deny。
- R2/R3 仍未关闭：授权与 spawn 之间仍有异步窗口。
- 未测 `shellCommandPrefix` 与 user_bash 组合。
