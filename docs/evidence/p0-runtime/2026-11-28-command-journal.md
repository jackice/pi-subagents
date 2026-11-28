# commandId 去重持久化

- 日期：2026-11-28
- 代码：`src/runtime/command-journal.ts`、`src/runner/session-runner.ts`
- 测试：`tests/unit/command-journal.test.ts`、`tests/integration/real-runner-lease.test.ts`
- 证据：`command-journal-tests-2026-11-28.txt`
- 结论：runner 重启后同一 commandId 不重复执行；未完成命令保持 unknown，不自动重放。

## 1. CommandJournal

`commands.jsonl`：

- append-only JSONL，0600，每条 fsync。
- 记录 `{commandId, kind, payload, state, result?, timestamp}`。
- `state`：`accepted`、`completed`、`unknown`。
- `load()` 按 commandId 取最后一条；坏行抛 `CORRUPT_COMMAND`。
- 1 MiB 上限，超限保留后一半并原子截断。

## 2. Runner 去重

- 启动时加载 journal；`completed` 结果进入内存 cache。
- `once(commandId, kind, payload, run)`：
  - 内存 completed → 同 payload 直接返回；冲突 `COMMAND_CONFLICT`。
  - 内存 in-flight → 复用 promise。
  - journal completed → 返回缓存。
  - journal accepted/unknown → `COMMAND_UNKNOWN`，不执行。
  - 无记录 → 先写 `accepted`，执行后写 `completed`；执行抛错写 `unknown`。
- 无 commandId 的旧调用保持不持久化。

## 3. 控制重试配合

- `RemoteControlExecutor` 断线重试使用同一 commandId。
- runner 端 in-flight/已完成去重，避免重试产生重复 steer/cancel。
- `COMMAND_UNKNOWN` 不自动重试，由 facade 记录 unknown，等待人工核实。

## 4. 实测

- `command-journal.test.ts`：last-state replay、0600、坏行。
- `real-runner-lease.test.ts` 新增：
  1. 第一次 runner 执行 steer `persisted-command`；
  2. SIGKILL runner；
  3. 同一 manifest 重启 runner；
  4. 同 commandId 再 steer 返回 `queued`；
  5. 新 runner `result.steers` 为空，证明没有重复执行；
  6. journal 中该 command 为 `completed`。
- 预置 `accepted` command 后重启：同 commandId 返回 `COMMAND_UNKNOWN`，runner 不执行、`result.steers` 为空。
- 全量测试：**43/43 pass**。

## 5. accepted-only reconciliation

- `commands.jsonl.reconciliations.jsonl` 记录 `commandId`、`abandon|unknown`、`confirmedBy`、`reason`、时间；0600/fsync。
- `CommandJournal.reconcile`：仅 accepted/unknown 可确认；completed 拒绝；同 commandId 幂等。
- runner 启动/请求时发现 accepted command 有 reconciliation → `COMMAND_ABANDONED`，不执行，要求新 commandId。
- CLI：

```bash
node src/runner/reconcile-main.ts <commands.jsonl> <commandId> <abandon|unknown> <confirmedBy> <reason>
```

- 原 command 记录不覆盖；reconciliation 是独立证据。
- 实测：accepted-only → `COMMAND_UNKNOWN`；确认 abandon → `COMMAND_ABANDONED`；`result.steers` 仍为空。
- 产品入口：`/subagents reconcile [<commandId> | --list] [--journal path] [--decision abandon|unknown] [--reason text]`，需 TUI 确认；无 ID 时列出候选。
- 全量测试：**52/52 pass**。

## 6. 未完成

- accepted-only 仍需用户显式 reconciliation；PTY 探针用 F11，产品用 `/subagents reconcile`。
- journal command cache 最多 128 条；超限删除最旧内存 cache，但磁盘保留（trim 时压缩）。
- command payload 明文保存（不含 secret；调用方不得放 token）。
- 无跨 host/网络文件系统支持；journal 同步 I/O。
