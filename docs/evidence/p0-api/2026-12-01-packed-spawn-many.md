# P0-07 packed spawnMany

- 日期：2026-12-01
- 状态：**PASS**

Packed 第二扩展通过 facade：

```text
spawnMany(mode=background, 2 tasks) → wait × 2
```

结果：

| 项 | 结果 |
|---|---|
| spawnMany | ok |
| run 数 | 2 |
| 终态 | `succeeded` / `succeeded` |
| 输出 | `PACKED_DONE` ×2 |

宿主：持久 Node host `probes/p0-api/host-packed.mjs`。

说明：带 `PI_SUBAGENTS_TEST_SLOW=1` 时宿主 exit 13；无 slow 时稳定通过。slow 组合另行定位。

证据：`packed-spawn-many-2026-12-01.json`
