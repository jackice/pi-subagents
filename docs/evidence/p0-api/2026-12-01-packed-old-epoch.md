# P0-07 packed old epoch

- 日期：2026-12-01
- 状态：**PASS**

Packed 第二扩展发送 mutating `spawn`，epoch 为 `stale-epoch`。

结果：

| 项 | 结果 |
|---|---|
| stale.ok | false |
| code | `STALE_EPOCH` |
| 创建 run | 否 |

持久 Node host：`probes/p0-api/host-packed.mjs`。

证据：`packed-old-epoch-2026-12-01.json`
