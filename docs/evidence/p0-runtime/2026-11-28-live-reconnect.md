# Live reconnect 与事件 gap

- 日期：2026-11-28
- 代码：`src/transport/event-stream.ts`、`src/transport/uds.ts`、`src/runner/session-runner.ts`
- 测试：`tests/integration/event-stream.test.ts`
- 证据：`live-reconnect-tests-2026-11-28.txt`
- 结论：进程内事件历史 + 自动重连 + gap→snapshot 切片通过；事件历史不持久化。

## 1. Runner 事件历史

- runner 保留最近 **256** 个语义事件（内存）。
- `subscribe` 接受 `{ afterSequence }`：
  - 请求序号仍在历史范围：按序补发 missed events；
  - 太旧或超前：发 `gap { from, to, requested }`，随后发 `snapshot`；
  - 无 `afterSequence`：只发当前 snapshot。
- 每个事件仍带单调 `sequence`、runId、attemptId。

## 2. UdsEventStream

- 维护 `watermark`。
- 连接断开后按 `reconnectDelayMs` 自动 `client.reconnect()`，再 `subscribe(afterSequence=watermark)`。
- 连续事件直接应用；`sequence !== watermark+1` 视为 gap，主动 drop 重连。
- `gap` 后等待 snapshot，重置 watermark；`snapshot`/`result` 仍是权威恢复源。
- `UdsClient` 新增 `onClose`、`reconnect`、`drop`；控制请求在断线时不自动重试（receipt/journal 仍负责幂等）。

## 3. 实测

`tests/integration/event-stream.test.ts`：

1. 初始订阅，发布事件 1、2；
2. `client.drop()`；断开期间发布事件 3、4；
3. event stream 自动重连，服务器按 `afterSequence=2` 补发 3、4；
4. watermark=4；
5. 再次断开，发布 5–8，历史窗口只保留 7、8；
6. 重连请求 after=4 超出历史，收到 `gap` + `snapshot`；
7. watermark 提升到当前 sequence。

测试总计：**26/26 pass**（control 11 + journal 4 + lease 5 + auth 1 + fake UDS 1 + real runner 3 + event stream 1）。

## 4. PTY

- PTY 已使用 `UdsEventStream` 订阅 runner 事件；自动重连后按 watermark 继续。
- 在正常路径下 steer 仍通过：`steer-delivered`、`runtime-terminal`、`journal_runs=1`。
- 未在真实 PTY 中强制断线；协议层 reconnect/gap 由 integration test 覆盖。

## 5. 未完成

- 事件历史只在 runner 内存，runner 重启/跨进程重启后不能补发；只能 snapshot/result。
- 无持久化 event log/分片/背压；256 条上限是切片值。
- 控制请求断线不自动重试；需要调用方依靠 journal receipt 与显式幂等命令。
- 无 controller 断线检测事件、自动 lease 释放、launch gap、TERM/KILL 后代清理。
- PTY 强制断线/重连的 UI 用例未跑。
