# P0-08 重做：editor-ready、30 对、cleanup

- 日期：2026-11-30
- 状态：**proposed，待复审**；不声称 P0-08 通过
- 端点：monotonic spawn → 编辑器接收并回显无害 `ZQ` 输入
- idle：ready 后 10s 静置，再 5 次 1Hz RSS
- 样本：30 对随机 A/B/D，seed `20261130`

## 1. 方法修正

- `scripts/perf-baseline.py` 使用 `time.monotonic()`；
- 每样本复制独立 `agentDir`（auth/models/settings），删除测试主题；
- 等待编辑器接收 `ZQ` 并回显后才记 ready；
- ready 后静置 10s，1Hz 采样 5 次；
- `scripts/perf-compare.py` 记录 Pi/Node/extension/agentDir/args，随机交错，计算 paired delta 与 nearest-rank P95；
- `scripts/perf-concurrency.mjs` 使用绝对 1/10/60s checkpoint，记录 FD delta、active handle 名称、lease、runner RSS peak。

## 2. A/B/D 30 对

| 组 | ready 中位数 | ready P95 | RSS 中位数 | RSS P95 |
|---|---:|---:|---:|---:|
| A | 6033.1ms | 6056.0ms | 145,064KiB | 146,512KiB |
| B | 6043.6ms | 6057.6ms | 124,528KiB | 125,392KiB |
| D | 6037.7ms | 6059.9ms | 135,592KiB | 139,600KiB |

Pairwise：

| 对比 | ready 中位数 | ready P95 | 范围 |
|---|---:|---:|---:|
| B − A | +7.1ms | +35.7ms | −31.8…+45.0ms |
| B − D | +5.0ms | +29.0ms | −41.7…+37.5ms |
| A − D | −4.8ms | +31.7ms | −43.2…+54.1ms |

B 的 idle RSS 低于 A 和 D；ready 与 D 的差在 +50ms 计划初始预算内。失败样本 0。

## 3. cleanup

| n | ready | runner peak sum | 1/10/60s handles | FD delta | leases | 残留 |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 333ms | 176,400KiB | 空/空/空 | +1 | 0 | 无 |
| 2 | 400ms | 355,856KiB | 空/空/空 | 0 | 0 | 无 |
| 4 | 530ms | 726,592KiB | 空/空/空 | 0 | 0 | 无 |

60s checkpoint 以 abort 为起点，记录 elapsedMs；不再用累计 1/11/71s。

## 4. Render

| 项 | P50 | P95 |
|---|---:|---:|
| compact tool card | 0.0015ms | 0.0036ms |
| inspector 100 行 | 0.0053ms | 0.0252ms |

仍是组件级，不含真实 Pi renderer/PTY；预算中标记 `unmeasured`，不作为 gate 通过。

## 5. 仍未完成

- 真实 Pi renderer/PTY timing；
- token、UI redraw、长任务、100 串行；
- cleanup 的 socket/listener 显式枚举仍有限；
- 预算需用户与 Reviewer 冻结并复审；
- P0-08 仍不能标记 passed。
