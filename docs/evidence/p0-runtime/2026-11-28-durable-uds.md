# Durable journal + UDS runner 切片

- 日期：2026-11-28
- 代码：`src/runtime/journal.ts`、`src/runtime/control.ts`、`src/transport/uds.ts`
- 测试：`tests/unit/control.test.ts`、`tests/unit/journal.test.ts`、`tests/integration/durable-uds.test.ts`
- 结论：**切片通过；P0-04/P0-06 仍为 running**，因为还没有 lease/epoch、跨进程 PTY 控制、真实 runner 与完整 recovery。

## 1. Durable journal

布局：

```text
<journal>/runs/<runId>/attempts/<attemptId>/
  state.json
  controls.jsonl
```

- `state.json`：快照，原子 tmp + rename + 文件 `fsync` + 目录 `fsync`，0600。
- `controls.jsonl`：append-only，每条 command 一次 `fsync`；重放时同一 commandId 取最后一条 receipt。
- UUID、目录、身份、JSON 完整性校验；坏 JSON 抛 `JournalError`，不重放。
- journal root 拒绝 symlink；文件模式 0700/0600。
- `DurableJournal.load` 返回 snapshot + 全部 command；`readReceipt` 取最后 receipt。

## 2. Facade 接入

`createControlRuntime({ journal })`：

- `spawn` 先写初始 snapshot。
- `cancel` 写 `cancelling` snapshot + accepted command，再调用 executor；delivered/unknown 与 terminal 均先落盘再发布事件。
- `steer` 写 accepted command，再调用 executor；queued/delivered 落盘。
- `complete` 提交成功/失败终态；`cancelling` 时禁止 succeeded。
- `restore(handle)` 从 journal 重建 run 与 receipts；无需重新 spawn。
- 无 executor 的恢复 run 对新 cancel/steer 返回 `controller_unavailable`，已有 commandId 仍幂等。

单元测试覆盖：

- 10 项 control 测试（含 durable restore）
- 4 项 journal 测试（原子快照、append receipt、坏 JSON、0700/0600、symlink 拒绝）

## 3. UDS runner

`src/transport/uds.ts`：

- 4-byte big-endian length + JSON，上限 128 KiB；非法请求/超限关闭连接。
- `createUdsServer` 支持 short path、socket 冲突拒绝、请求/回复一次。
- `UdsClient` 持久连接、requestId、超时、断线拒绝所有 pending。
- `RemoteControlExecutor` 实现 `abort()`/`steer()`，通过 `cancel`/`steer` 请求控制 runner。

跨进程集成测试：

- spawn 独立 Node runner（`tests/fixtures/uds-executor-runner.ts`）；
- facade + durable journal + `RemoteControlExecutor`；
- steer → queued；cancel → accepted → delivered → cancelled；
- runner canary 收到 `P0_STEER_MESSAGE` 与 `cancel`；
- `controls.jsonl` 同时保留 accepted/queued/delivered；
- 进程销毁后新建 runtime，`restore` 得到 cancelled，重复 cancel 幂等，新 cancel `run_terminal` 拒绝。

## 4. PTY journal 证据

`control_pty_probe.py` 现在设置 `P0_JOURNAL_ROOT`；四个模式均得到 `journal_runs=1`，并与 receipt/runtime-terminal 证据同时存在。

## 5. 未完成

- journal 仍为同步文件 I/O，没有锁、lease、事务 admission、GC。
- UDS 没有认证/lease/epoch、只读 observer、live reconnect、结果分片。
- PTY 仍使用进程内 executor；尚未把 child session 放到 UDS runner 进程。
- 未验证 runner crash/restart、launch gap、PID reuse、TERM/KILL 后代。
- 未验证 resume/follow-up 与跨进程 controller 接管。
