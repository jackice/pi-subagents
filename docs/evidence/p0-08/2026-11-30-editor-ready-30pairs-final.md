# P0-08 重做最终采样

- 日期：2026-11-30
- 状态：proposed，待独立复审
- 端点：monotonic spawn → 编辑器回显 `ZQ`
- idle：ready 后 10s + 5×1Hz
- 样本：30 对随机 A/B/D

## A/B/D

| 组 | ready 中位数 | ready P95 | RSS 中位数 | RSS P95 |
|---|---:|---:|---:|---:|
| A | 278.15ms | 298.3ms | 157,720KiB | 159,792KiB |
| B | 230.50ms | 245.5ms | 136,528KiB | 141,488KiB |
| D | 225.55ms | 246.1ms | 131,592KiB | 133,232KiB |

Pairwise（逐对差值）：

| 对比 | ready 中位数 | ready P95 | RSS 中位数 | RSS P95 |
|---|---:|---:|---:|---:|
| B − A | −51.35ms | −15.4ms | −21,696KiB | −16,576KiB |
| B − D | +4.30ms | +25.3ms | +4,912KiB | +9,136KiB |
| A − D | +53.50ms | +85.9ms | +26,328KiB | +28,880KiB |

失败样本 0；90 个样本各有独立 agentDir，临时目录在本次运行后清理。

## cleanup（5 次独立进程重复）

`scripts/perf-concurrency-compare.mjs`，每档 5 个新进程，随机顺序：

| n | ready 中位数 | ready P95 | peak 中位数 | peak max | cleanup lease | cleanup sockets | FD delta | alive |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 333ms | 343ms | 174,224KiB | 174,272KiB | 0 | 0 | 0 | 0 |
| 2 | 382ms | 396ms | 356,400KiB | 357,040KiB | 0 | 0 | 0 | 0 |
| 4 | 470ms | 511ms | 722,144KiB | 742,608KiB | 0 | 0 | 0 | 0 |

cleanup 的 `PipeWrap` 3 个是测试 harness 的 stdio，不随 n 增长；已降为 informational。新增显式 sockets/timers 计数：活跃与 60s cleanup 均为 0；活跃期 lease 数 n 证明资源已建立。60s checkpoint 无残留，FD delta 0。

## 100 串行（faux detached）

`scripts/perf-serial100.mjs`，100 次独立 detached run：

| 指标 | 结果 |
|---|---:|
| 成功 | 100/100 |
| ready 中位数 | 331.4ms |
| ready P95 | 354.8ms |
| 5s 后 leases | 0 |
| active handles | [] |
| RSS 采样 | 174.5–176.5MiB 稳定 |

## 仍未完成

- 真实 Pi renderer/PTY timing；
- token、UI redraw、长任务；
- 1/2/4 每档仍单样本，未随机重复；
- budget 需复审冻结。

## 第三次评审（P008Review）

verdict：**blocked**；specCompliance fail，codeQuality pass。

已修复：

- 6s ready floor 消除，ready 203–310ms；
- auth 临时目录清理；
- paired RSS 改为逐对；
- lease 路径与释放修复，活跃 n→cleanup 0；
- runner peak 10s；
- render 标 unmeasured/not a gate。

仍阻断：

- 绝对 editor-ready 300/320 仍放过 A；预算已收紧为 270/295，A 278.15/298.3 将失败；
- 1/2/4 并发仍单样本，budget 标 blocked；
- socket/listener/timer 未显式枚举，activeHandles 降为 informational；
- 10s runner peak 不是 long-task；
- token、UI redraw、长任务、100 串行、真实 PTY 仍 blocked。
