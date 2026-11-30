# Pi 1.6.1 user_bash 超时 TUI

- 日期：2026-11-30
- 状态：**PASS**
- 探针：`probes/p0-gate/user_bash_timeout_pty_probe.py`

## 场景

真实 Pi 1.6.1 TUI，Gate 0.2.0：

- `--approval-timeout-ms 1200`；
- 输入 `!rm -rf <canary-dir>`；
- Gate 弹出 HIGH 审批框；
- 不按 Allow/Deny/Esc，等待超时；
- 超时后 `/quit`。

## 结果

| 项 | 结果 |
|---|---|
| timeout_ms | 1200 |
| markers | Allow once / Deny / `Blocked by approval gate (timeout)` |
| timed_out | true |
| canary | 存活 |
| exit | 0 |
| 总耗时 | 2.56s |

Gate 超时后拒绝命令，未执行 `rm`。

## 限制

- 未覆盖 R2/R3 授权与 spawn 的精确 fsAccess 窗口；
- 未做父 TUI A/B。

证据：`user-bash-timeout-tui-2026-11-30.json`
