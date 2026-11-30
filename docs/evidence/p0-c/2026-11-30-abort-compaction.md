# P0-03 abort / compaction from a clean pack

- 日期：2026-11-30
- 状态：**PASS（abort/compaction 切片）**

## 环境

- `npm pack` 后在临时 app 安装 tarball；
- SDK `@earendil-works/pi-coding-agent@1.6.1`、`@earendil-works/pi-ai@1.6.1`；
- SDK 为实际目录，非 symlink；
- foreground 与 detached 都从该 clean app 运行，不再使用仓库 node_modules。

## compaction

| 路径 | status | summary | tokensBefore | estimatedTokensAfter |
|---|---|---|---|---|
| foreground | PASS | P0C_COMPACTION_SUMMARY | 35565 | 22290 |
| detached | PASS | 同上 | 同上 | 同上 |

normalized 结果 deep-equal；仅随机 `firstKeptEntryId` 排除。

## abort

- faux `tokensPerSecond=10`；
- 100ms 后 `session.abort()`；
- foreground/detached 均为 `stopReason=aborted`、finalText 空、无 tool 事件；
- auth 均为 `{}`。

## ready / RSS

- ready 在 `bindExtensions` 与 `activeTools` 校验（read）之后写入；
- RSS：foreground 175.9 MiB，detached 175.8 MiB；
- 三条 ready 均含 `activeTools:["read"]`。

证据：`scenarios-2026-11-30.json`
