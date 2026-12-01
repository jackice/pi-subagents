# P0-07 packed reattach

- 日期：2026-12-01
- 状态：**PASS**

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

packed 第二扩展成功接管运行中的 detached run 并取消。

证据：`packed-host-reattach-2026-12-01.json`
