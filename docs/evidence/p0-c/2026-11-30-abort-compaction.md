# P0-03 abort / compaction across three paths

- 日期：2026-11-30
- 状态：**PASS（abort/compaction 切片）**

## 环境

- foreground：父进程内执行；
- detached：Node 子进程；
- clean packed：`npm pack` 后安装到临时 app，SDK 1.6.1 为实际目录（非 symlink）。

## compaction

| 路径 | status | summary | tokensBefore | estimatedTokensAfter | tool events |
|---|---|---|---|---|---|
| foreground | PASS | P0C_COMPACTION_SUMMARY | 35565 | 22290 | read start/end |
| detached | PASS | 同上 | 同上 | 同上 | 同上 |
| clean packed | PASS | 同上 | 同上 | 同上 | 同上 |

三条路径 normalized 结果 deep-equal；仅 `firstKeptEntryId` 因 session 随机 ID 不同，已排除。

## abort

- faux `tokensPerSecond=10`；
- 100ms 后 `session.abort()`；
- 三条路径 `stopReason=aborted`；
- `finalText` 为空；
- 无 tool 事件；
- auth 均为 `{}`。

三条路径 normalized 结果 deep-equal。

证据：`scenarios-2026-11-30.json`
