# Gate ApprovalGate headless timeout

- 日期：2026-11-30
- 状态：**PASS**
- 探针：`probes/p0-gate/gate-timeout-headless.mjs`

## 方法

直接实例化 Gate `ApprovalGate`，真实 timer 60ms，prompt 永不 resolve：

- 不使用 TUI/PTY；
- 不依赖 Pi 会话；
- 断言 timeout、prompt cancel、authorization 为空、pending 清零；
- 超时后再次请求仍能正常 timeout。

## 结果

| 项 | 值 |
|---|---|
| timeoutMs | 60 |
| elapsed | 61.9ms |
| first decision | `timeout` |
| promptCalls | 1 |
| cancel | 1 |
| authorization | null |
| second decision | `timeout` |
| pendingCount | 0 |

## 说明

Gate 的超时 timer 使用 `unref()`；独立 headless 脚本需自身保持事件循环，Pi 宿主本身有活跃句柄，不受影响。

## 未覆盖

- 真实 Pi `--approval-timeout-ms` + TUI 组合；
- R2/R3 授权与 spawn 之间窗口；
- TERM/KILL 后代。

证据：`gate-timeout-headless-2026-11-30.json`
