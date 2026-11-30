# Gate bash abort descendant cleanup

- 日期：2026-11-30
- 状态：**PASS**
- 探针：`probes/p0-gate/descendants-headless.mjs`

## 场景

通过真实 Gate 扩展在 headless SDK session 中执行：

```bash
sh -c 'trap "" TERM; sleep 300'
```

`tool_execution_start` 后 250ms 调用 `session.abort()`。

## 结果

| 项 | 结果 |
|---|---|
| tool_execution_start | 有 |
| tool_result | `isError=true`，`Command aborted` |
| 取消前已存在 `sleep 300` | 无 |
| 取消后新残留 | **无** |
| 总耗时 | 1388ms |

断言 `after - before = []` 通过。

## 限制

- 该命令的子进程忽略 TERM；SDK 取消后未留下进程；
- 未构造精确 fsAccess 授权窗口（R2/R3 仍为上游限制）；
- 未覆盖真实 Pi TUI `!` 路径。

证据：`gate-descendants-headless-2026-11-30.json`
