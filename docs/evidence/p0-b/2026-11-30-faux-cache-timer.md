# P0-02 faux cache warming timer

- 日期：2026-11-30
- 状态：**PASS**（timer 机制）

## 设置

- faux model：`promptCache { short: 20, long: 3600 }`
- `cacheWarming: idle`
- 20s TTL → warm 在 10s 后到期

## 结果

| 阶段 | state | calls |
|---|---|---|
| prompt 后 | `scheduled` | 1 |
| `session.dispose()` 后 | `inactive: inactive` | 1 |
| 越过 `nextWarmAt` 12s 后 | `inactive: inactive` | 1 |

`decision.action=warm`，`expectedSavings=5.2499`；timer 已创建，dispose 后未触发 warm 请求。

## 边界

- 这只证明 Pi cache warmer 的创建/取消机制；
- 真实 provider 的 cache lifetime 仍不可用（luna），真实 warming 不能据此宣称通过。

证据：`faux-cache-timer-2026-11-30.json`
