# P0-08 性能预算提案

- 日期：2026-11-29
- 状态：**blocked，未冻结**
- 文件：`performance-budget.json`
- 独立评审：`P008Review` verdict **fail**（2026-11-29）

## 1. 提案阈值

| 指标 | 阈值 |
|---|---:|
| cold ready | median ≤250ms，P95 ≤300ms，20 对 |
| idle RSS | median ≤180,000KiB，P95 ≤190,000KiB |
| runner RSS | median ≤210,000KiB，4 并发 sum ≤800,000KiB |
| render P95 | card ≤2ms，100 行 inspector ≤15ms |
| 并发 ready | 1≤450ms，2≤550ms，4≤700ms |
| cleanup | 进程 0、active handles 0、FD delta ≤1，1/10/60s |

## 2. 当前实测

| 组 | ready | RSS |
|---|---:|---:|
| A | 206ms | 164,792KiB |
| B | 159ms | 136,144KiB |
| D | 149ms | 134,112KiB |
| C OMP | 255–264ms 首次输出 | 370,944–388,432KiB |

并发：1/2/4 ready 340/408/532ms；60s cleanup 无残留、handles 0、FD 15 稳定。

## 3. 未冻结原因

- 阈值尚未由用户与独立 Reviewer 签收；
- 真实 Pi renderer/PTY timing 未测；当前 render 是组件级；
- C 是不同宿主，不能作为 Pi 候选直接预算；
- 未覆盖长任务/真实模型 token 成本；
- 需要记录硬件/网络/模型条件和失败样本处理。

## 4. 使用规则

在用户与 Reviewer 冻结前：

- 不得据此宣称 G6 性能通过；
- 不得因候选失败临时放宽；
- 任何阈值变更需 ADR、重跑基线和用户批准。

## 5. Reviewer 阻断

`P008Review` 判定 fail，主要阻断：

- ready 不是 editor-ready；缺少无害输入 echo 与 monotonic；
- idle RSS 不是 10s 静置 + 5s@1Hz；
- 冷样本 374ms/233,968KiB 被省略；
- render 是 expanded component，不是真实 Pi renderer/PTY；
- cleanup handles 指标在 runner 存活时已为 0，缺少 socket/listener/timer/lease/后代；
- runner RSS 只有单点，不是 steady/peak；
- 阈值宽于 §12.2 B-D +50ms/+15MiB，且会放过回归到 A；
- 20 对 artifact 缺少 Pi/extension/agentDir/cache/失败元数据；
- 未测 token、UI redraw、长任务、100 串行、ready≥30。

因此 `performance-budget.json` 改为 `status: blocked`，观测值仅记录为 `observedNotAcceptance`，不得用于 G6。
