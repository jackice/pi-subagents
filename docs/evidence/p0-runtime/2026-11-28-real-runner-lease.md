# 真实 child session + UDS runner + controller lease

- 日期：2026-11-28
- 代码：`src/runner/session-runner.ts`、`src/runner/runner-main.ts`、`src/runtime/lease.ts`
- 测试：`tests/integration/real-runner-lease.test.ts`、`tests/unit/lease.test.ts`
- 结论：真实 `createAgentSession` 子会话已在独立 UDS runner 进程运行；lease/epoch 校验通过。P0-04/P0-06 仍为 running。

## 1. Real runner

`session-runner.ts`：

- 在独立 Node 进程创建真实 `createAgentSession` 子会话（Pi 1.6.1 SDK、faux provider、真实 slow tool）。
- 启动 UDS server，写 `ready.json`、`identity.json`（pid/nonce/socket/leaseId/epoch）。
- 方法：
  - `hello` / `snapshot`：返回 runId、attemptId、state、event/steer 计数；
  - `steer`：调用 `session.steer`，返回 `queued`/`delivered`；
  - `cancel`：调用 `session.abort()`，写 `result.json`（`cancelled`）；
  - prompt 完成写 `succeeded`/`failed`。
- 子会话工具的 abort signal 协作退出；取消后 result state=cancelled，finalText 为空。

## 2. Controller lease / epoch

`ControllerLeaseStore`：

- `controller.lock`（`wx`）+ `controller.json`（原子写、fsync、0600）。
- `acquire({leaseId, epoch, sessionId, nonce})`：
  - 同 lease/epoch 幂等；
  - 低/同 epoch 不同 lease → `STALE_EPOCH`；
  - 更高 epoch 无 takeover → `LEASE_HELD`；
  - release 后可获取新 lease。
- `validate` 精确匹配 leaseId+epoch。
- `assertLease` 缺 auth → `LEASE_REQUIRED`；旧 epoch → `STALE_EPOCH`；不匹配 → `FORBIDDEN`。

Runner 每个 `hello/snapshot/steer/cancel` 请求都校验 `request.auth`；UDS `RemoteControlExecutor` 现在携带 `{leaseId, epoch}`。

## 3. 实测

`tests/integration/real-runner-lease.test.ts`：

1. 父进程创建 lease epoch=1，spawn 真实 runner 进程；
2. facade + durable journal + `RemoteControlExecutor`；
3. steer → `queued`；
4. cancel → `accepted` → `delivered` → terminal `cancelled`；
5. runner result：`state=cancelled`，`steers=[P0_REAL_STEER]`，含 `tool_execution_start:slow_probe`，无最终文本；
6. journal `controls.jsonl` 含 cancel accepted/delivered；
7. 旧 epoch=0 客户端 → `STALE_EPOCH`；
8. 无 auth 客户端 → `LEASE_REQUIRED`；
9. 新 runtime `restore` → cancelled；重复 cancel 幂等；新 cancel `run_terminal` 拒绝。

测试总计：**20/20 pass**（control 11 + journal 4 + lease 3 + UDS fake 1 + real runner 1）。

## 4. PTY 接入

- PTY 扩展不再创建进程内 child；它创建 lease、spawn `runner-main.ts`、通过 `UdsClient.onEvent` 订阅 runner 事件。
- `tool_start/tool_end/assistant/steer_delivered/state` 驱动 HUD/Inspector；stop/steer/Esc 通过 facade + `RemoteControlExecutor` 到达 runner。
- 四模式证据：`docs/evidence/p0-pty/control-runner-*-120x40-2026-11-28.txt`；均 `journal_runs=1`，stop/escape 含 `tool_aborted`、`cancel-receipt-delivered`、`runtime-terminal`。
- 运行中/完成后 Inspector 证据：`subagent-runner-*-inspector-120x40-2026-11-28.txt`。

## 5. 未完成

- lease renewal/takeover 已有控制器侧与 runner 每请求重读；仍缺 OS peer 认证、只读 observer、live reconnect、launch gap、PID reuse、TERM/KILL 后代清理。
- runner 单 child、无 admission/queue/GC；result 无分片；事件推送是 best-effort，snapshot/result 才是恢复源。
- journal I/O 同步；锁/事务仍是最小切片。
- resume/follow-up 与断线后 controller 接管未完成。

