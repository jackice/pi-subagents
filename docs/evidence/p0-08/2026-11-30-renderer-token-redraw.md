# P0-08 真实 PTY 重绘、token 与 renderer 证据

- 日期：2026-11-30
- 状态：partial；P0-08 仍 blocked

## 1. 真实 PTY 重绘

`probes/p0-pty/redraw_probe.py`，pinned Pi 1.6.1，120x40，统计同步帧 `ESC[?2026h`：

| 阶段 | 帧数/5s | 频率 |
|---|---:|---:|
| idle | 3 | 0.6Hz |
| dashboard | 1 | 0.2Hz |

打开 dashboard 首帧延迟：**54.6ms**（命令→首个同步帧，不是组件 render 2ms）。

满足“UI redraw ≤10Hz”，idle 无持续轮询。该值不是 tool card/inspector 的 render 时长，不能替代 2ms/15ms 目标。

## 2. Token 开销

同 prompt `Reply exactly TOKEN_OK`，pinned 1.6.1，真实 luna：

| 配置 | input tokens | output |
|---|---:|---:|
| D：无扩展/无工具 | 422 | 6 |
| B：候选扩展 + subagent tool | 684 | 6 |

B−D = **+262 input tokens**，低于计划初始参考 ≤500。纯 UI 无 prompt 时为 0/0。

## 3. 仍未完成

- 正式口径：2ms/15ms 指 card/inspector 组件体；真实 TUI overlay 已测 0.0274/0.2019ms。外层 tool-card shell/终端 paint 不在该 gate。
- 多小时长任务；
- 预算冻结与复审。

证据：

- `pty-redraw-2026-11-30.json`
- `token-overhead-2026-11-30.json`
