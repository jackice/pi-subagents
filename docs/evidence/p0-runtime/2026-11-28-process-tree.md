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
| 全量测试 | **123/123 pass** |
| 生产包 | 46.4 KB；`subagent tool: active` |

证据：

- `prototype-spawn-tests-2026-11-28.txt`
- `real-orphan-finish-2026-11-28.txt`
- `../p0-pack/2026-11-28-prototype-spawn-install-pty.json`

## 3. 真实付费孤儿进程

2026-11-28 用 `openai-codex/gpt-6-luna` 启动 integrator background run：

- 子 agent 执行 `nohup sleep 300 & echo $! > orphan.pid; sleep 300`；
- 记录 orphan PID `63962`，PPID `63961`，state `running`；
- 通过 `subagent` 工具 `action=cancel` 取消 run；
- cancel 后 500ms 内 `kill -0 63962` 失败，state `cancelled`。

证据：`real-orphan-cleanup-2026-11-28.txt`、`real-orphan-start-2026-11-28.txt`、`real-orphan-cancel-2026-11-28.txt`。

## 4. 自然完成后的 reparent 孤儿

2026-11-28 复测 `nohup sleep 300 & echo $!; echo DONE`：

- shell 退出后 orphan（pid 6519，ppid 1）曾存活，说明 `killDescendants` 看不到已 reparent 的进程；
- 修复：detached runner 在进程启动时 patch `ChildProcess.prototype.spawn`，记录所有 `detached` 子进程 PID（即进程组 ID）；
- finish/error 时对该组集合执行 `TERM` → 500ms → `KILL`，即使组 leader 已退出仍可清理 orphan；
- 成功复测：run `succeeded` 后 500ms 内 orphan 死亡。

证据：`real-orphan-finish-2026-11-28.txt`。

## 5. 未完成

- 取消路径的孤儿死亡已实测（见 §3）；机制可能同时包含 SDK abort 与 runner 清理，未单独归因。
- `pgrep` 依赖本机进程工具；不是内核 process group。
- Patch 依赖 Node `ChildProcess.prototype.spawn` 与 SDK bash 的 `detached:true`；SDK 改用其他 spawn 路径时需重验。
- 清理窗口内快速 reparent 的后代可能漏掉；grace 只有 500ms。
- 无 PTY 层 cancel 孤儿进程端到端证明。
