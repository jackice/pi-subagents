# 进程树清理（TERM → KILL）

- 日期：2026-11-28
- 代码：`src/runtime/process-tree.ts`、`src/runner/session-runner.ts`、`src/runtime/detached-backend.ts`
- 测试：`tests/integration/process-tree.test.ts`
- 证据：`process-tree-tests-2026-11-28.txt`
- 结论：**runner 终止/完成时清理后代的切片通过**

## 1. 实现

`descendantPids(pid)`：

- 用 `pgrep -P` 递归收集所有后代；进程不存在返回空。
- 去重，避免环。

`killDescendants(pid, {graceMs=500,pollMs=25})`：

1. 收集后代；
2. 逆序发 `SIGTERM`；
3. 等待全部退出或到 grace；
4. 仍存活者发 `SIGKILL`；
5. 返回尝试清理的 PID 列表。

集成：

- runner `finish()` 写 result 后清理；
- runner `SIGTERM`/`SIGINT` shutdown 先清理再关 server/dispose；
- detached 启动失败 path 清理 runner 后代后 `SIGKILL` runner。

## 2. 验证

`tests/integration/process-tree.test.ts` 启动：

```sh
sh -c 'trap "" TERM; sleep 30 & sleep 30 & wait'
```

- 确认至少 2 个后代；
- `killDescendants` 在 200ms grace 后 KILL；
- 所有后代 `isAlive=false`。

| 检查 | 结果 |
|---|---|
| 进程树集成测试 | 1/1 pass |
| detached/lease 回归 | 11/11 pass |
| 全量测试 | **122/122 pass** |
| 生产包 | 45.3 KB；`subagent tool: active` |

证据：

- `process-tree-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-process-tree-install-pty.json`

## 3. 未完成

- 未在真实付费 child bash 场景制造孤儿进程并取消；当前证明是真实进程树工具 + runner 回归。
- `pgrep` 依赖本机进程工具；不是内核 process group。
- 清理窗口内快速 reparent 的后代可能漏掉；grace 只有 500ms。
- 无 PTY 层 cancel 孤儿进程端到端证明。
