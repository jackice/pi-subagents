# H4 性能门禁

日期：2026-12-09。机器：macOS arm64、Node 25.9.0、Bun 1.3.14。基线来自 `baseline.md`（H0 同机 200 次采样）。

## 预算与结果

| 视图 | H0 P95 (ms) | H4 三轮 P95 (ms) | 相对基线 | 结论 |
|---|---:|---|---:|---|
| Task Card | 0.005125 | 0.002125 / 0.002708 / 0.004000 | ≤78% | PASS |
| Inspector | 0.094333 | 0.008875 / 0.011000 / 0.010167 | ≤12% | PASS |

- 每轮先构建再运行 `node scripts/perf-render.mjs`；采样 200 次。
- Inspector 增加“同一 source 引用 + 宽度 + query”的换行视口缓存；滚动只切窗口，宽度变化才重算。首次以旧实现测得 P95 0.102–0.110 ms（基线的 108%–117%），按计划不得以噪声放行，修复后复测降至 ~0.01 ms。
- Task Card p95 与 H0 同量级，无退化。

## 硬断言（非平均值）

| 断言 | 证据 |
|---|---|
| idle timer = 0 | `[U18] dashboard coalesces subscription events and keeps no idle timer` |
| 活动 ≤1 elapsed timer | `[U18] dashboard runs exactly one elapsed timer while work is active`；`[U18] inspector only ticks while the exact attempt is active`；HUD controller 单计时器 |
| 事件合并 ≤10Hz | Dashboard/Inspector 100ms 合并；HUD 100ms 合并，均有 mock 计时器测试 |
| 终态即时 | 订阅在终态事件直接 requestRender；receipt 终态在成员完成时立即写入 |
| 注册/移除 1/1 | `[U17]` 断言同一 epoch 仅一次 `setWidget`，切 epoch/关闭各移除一次 |
| render FS = 0 | UI 只读注入快照；`subscribeAttempts` 走内存事件，渲染路径无磁盘访问 |
| 额外模型请求 = 0 | 指标仅来自 SDK 事件与已有 `usageSince`；无新 provider 调用 |

## 限制

- 微基准不代表真实 TUI 帧时间；真实宿主 5 尺寸矩阵见 `evidence/h4-host-matrix.md`。
- heap/RSS 为短进程采样，不作为长运行泄漏判定。
