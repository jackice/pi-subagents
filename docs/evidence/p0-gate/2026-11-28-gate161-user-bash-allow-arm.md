# Gate 0.2.0 + Pi 1.6.1 user_bash allow / arm

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- Gate：`/tmp/p0-gate161/node_modules/@jackice/pi-approval-gate`（0.2.0）
- 探针：`probes/p0-gate/user_bash_pty_probe.py`

## 1. Allow once

- 输入 `!rm -rf <canary-dir>`；
- 等待 0.9s 越过 500ms arm 窗口；
- Enter 选择默认 `Allow once`；
- 结果：命令执行，canary 目录被删除，`canary_survived=false`；
- 退出 0。

证据：`gate161-user-bash-approve-2026-11-28.json`。

## 2. Arm 窗口

- 审批框出现后立即 Enter（<500ms）；
- Gate 不执行，arm 窗口拒绝；
- 随后 Esc；
- 输出 `Blocked by approval gate (deny); command was not executed.`；
- canary 存活，退出 0。

证据：`gate161-user-bash-arm-2026-11-28.json`。

## 3. 结论

| 检查 | 结果 |
|---|---|
| Allow once 正向执行 | PASS |
| Arm 窗口拒绝 | PASS |
| Esc deny | PASS（既有） |
| R2/R3 | 仍为上游已知限制 |

## 4. 未完成

- timeout 后 deny 未单独测。
- 父 TUI A/B 与 `shellCommandPrefix` 组合未测。
