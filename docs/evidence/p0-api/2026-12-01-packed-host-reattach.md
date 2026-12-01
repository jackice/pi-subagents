# P0-07 packed reattach

- 日期：2026-12-01
- 状态：**INVALID（同 host 已持有 handle）**

## 宿主

持久 Node host `probes/p0-api/host-packed.mjs`，SDK 1.6.1，产品 bundle + packed 第二扩展。

## 流程

```text
spawn slow → inspect running → wait 1200ms
→ reattach → cancel → wait
```

## 结果

| 项 | 结果 |
|---|---|
| spawn state | `running` |
| reattach | ok |
| reattach state | `running` |
| cancel | `cancelled` |
| wait | `cancelled` |
| error | null |

复核发现该 run 已在同一 host 的 service.jobs 中且有 handle；`SubagentService.reattach` 当时直接 no-op，因此该证据不能证明真正接管。

证据：`packed-host-reattach-2026-12-01.json`
