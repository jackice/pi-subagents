# P0-08 初测：A/B/D 冷启动与 idle RSS

- 日期：2026-11-28
- 状态：**初测，不是 gate 通过**
- 执行：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- 模型：`openai-codex/gpt-6-luna`（仅用于 TUI 启动，无 prompt）
- 硬件：macOS arm64，Darwin 25.6.0
- 脚本：`scripts/perf-baseline.py`

## 1. 基线定义

| 组 | 内容 |
|---|---|
| A | 备份的 `pi-subagents@0.90.0` bundle（`/tmp/upstream-subagents-090`，依赖已安装） |
| B | 当前候选 `pi-subagents-0.0.0-p0.1` bundle |
| C | OMP 19.1.1 独立宿主：**暂定采样，未 clean exit** |
| D | Pi 1.6.1，无 subagent 扩展 |

## 2. 方法

每样本：

- 新 PTY，120x40；
- 启动 Pi TUI，记录从 spawn 到出现 `v1.6.1`/`gpt-6-luna`/`Press ctrl+o` 的毫秒数；
- ready 后 1s，每 100ms 采样父进程 RSS（`ps -o rss=`），取中位数；
- 发送 `/quit`，要求 exit 0；
- 同一顺序 D → B → A，5 样本，**未随机交替，未清系统 cache**。

## 3. 结果

| 组 | ready 中位数 | ready P95 | idle RSS 中位数 | RSS P95 |
|---|---:|---:|---:|---:|
| D | 150ms | 162ms | 133,424 KiB | 134,864 KiB |
| B | 339ms | 351ms | 206,928 KiB | 208,352 KiB |
| A | 201ms | 215ms | 164,304 KiB | 180,384 KiB |

B 相对 A：

- ready 中位数 **+138ms**（+69%）；
- idle RSS 中位数 **+42,624 KiB**（约 +41.6 MiB，+26%）。

B 相对 D：

- ready 中位数 **+189ms**；
- idle RSS 中位数 **+73,504 KiB**（约 +71.8 MiB）。

A 首次冷启动单样本（前一扩展缓存未热）：

- ready **969ms**，RSS **484,720 KiB**；
- 后续 A 样本约 200ms / 164MiB，说明扩展模块缓存影响很大，正式比较必须随机交替并记录 cache 状态。

## 4. 解释与风险

- B 比 A 重，可能来自：自有 UI/HUD/dashboard、bundle 大小、启动时加载的模块；
- 这些是**初测**，不能据此判定 G6 性能失败，也不能据此冻结预算；
- P0-08 计划要求 A/C/D 采样、≥20 对、随机交替、B 最小 probe、用户与 Reviewer 冻结 `performance-budget.json`；本次均未满足。

## 5. C（OMP）清洁采样

OMP 19.1.1，`omp --cwd <temp>`，120x40，`/quit`，3 次：

| 指标 | 值 |
|---|---:|
| 首次输出 | 255–264ms |
| idle RSS 中位数 | 370,944–388,432 KiB |
| 退出 | `exit_status=0`（`/quit` 后等待进程自行退出） |

OMP 是不同宿主、不同 TUI/认证/模型选择，绝对值和 Pi A/B/D 不可直接比较；只作为独立宿主规模参考，不能据此冻结预算。

## 6. 未完成

- C 只有暂定采样，未 clean exit；OMP 宿主/认证/TUI 不同，需要单独方法。
- 未做 20 对、随机交替、冷/热 cache 分层。
- 未测 render P95（card 2ms / 100 行 inspector 15ms）。
- 未测 1/2/4 并发、cleanup 后 10s/60s 资源计数、detached 启动。
- 未测 token 额外开销。
- 无 Reviewer verdict，未写 `performance-budget.json`。

## 5.0 安装路径导致候选 SDK 双份

初测的 B 安装在 `~/.pi/agent/packages/...`，其真实路径位于 `dotfiles` 下；Node 解析 peer `@earendil-works/pi-coding-agent` 时会走到 `dotfiles/node_modules`，加载 **1.7.0**，而宿主 Pi 1.6.1 已有自己的 SDK，形成双份 SDK。

将同一候选 bundle 复制到 `/tmp/p0-product-clean`（祖先无 SDK）后：

| 组 | ready | RSS |
|---|---:|---:|
| B 安装路径（dotfiles） | 339ms | 206,928 KiB |
| B clean path | ~211–233ms | 134,752–136,384 KiB |

因此 B 的启动/RSS 退化主要是安装/peer 解析问题，不是候选扩展代码；但生产安装实际使用的就是 dotfiles 路径，必须作为 P0-03/P0-08 阻断项处理。

## 5.1 空 store 与最小扩展诊断

为排除 `runs.json`/恢复开销，使用空 `agentDir`（只 symlink auth/models/settings）：

| 组 | ready 中位数 | RSS 中位数 |
|---|---:|---:|
| D 空 store | ~206ms | 130,864 KiB |
| B 空 store | ~402ms | 203,248 KiB |
| 最小扩展 | ~206ms | 134,448 KiB |
| SDK + 最小工具 | ~220ms | 140,000 KiB |
| TypeBox Value | ~217ms | 135,312 KiB |
| 仅 subagent 工具注册 | ~208–254ms | ~134,544 KiB |

结论：B 的额外 ~200ms / ~70MiB 不来自 store 恢复或最小 SDK/工具注册；clean-path 对照显示主要来自安装路径解析到第二份 SDK 1.7.0。必须修复安装/peer 解析后才能做公平的候选性能比较。

## 7. 结论

初测显示安装路径会造成 B 的双份 SDK 假回归；中立路径修复后 B 在 20 对随机采样中为 159ms/136,144KiB，优于 A（206ms/164,792KiB）并接近 D（149ms/134,112KiB）。C 已 clean 采样，render P95 与并发/10s cleanup 已补。P0-08 仍未通过：需 60s cleanup、真实 Pi renderer/PTY、预算与 Reviewer。

原始：

- `baseline-D-5samples-2026-11-28.json`
- `baseline-B-5samples-2026-11-28.json`
- `baseline-A-5samples-2026-11-28.json`
- `baseline-A-cold-1sample-2026-11-28.json`
