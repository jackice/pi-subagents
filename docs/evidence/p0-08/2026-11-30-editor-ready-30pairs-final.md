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

## cleanup（lease 修复后）

| n | ready | runner peak sum | 1/10/60s leases | handles | FD delta | 残留 |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 318ms | 174,192KiB | 1→0→0 | [] | +1 | 无 |
| 2 | 400ms | 352,624KiB | 2→0→0 | [] | 0 | 无 |
| 4 | 532ms | 742,368KiB | 4→0→0 | [] | 0 | 无 |

活跃期 lease 数等于 n，cleanup 后为 0；60s 无残留。1.5s→10s runner peak 窗口已延长。

## 仍未完成

- 真实 Pi renderer/PTY timing；
- token、UI redraw、长任务、100 串行；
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
