# 持久事件历史与 launch gap

- 日期：2026-11-28
- 代码：`src/runtime/event-journal.ts`、`src/runtime/launch.ts`、`src/runner/session-runner.ts`、`probes/p0-pty/subagent-extension.ts`
- 测试：`tests/unit/event-journal.test.ts`、`tests/unit/launch.test.ts`、`tests/integration/launch-gap-event-journal.test.ts`
- 证据：`event-persistence-launch-gap-tests-2026-11-28.txt`
- 结论：事件持久化与 launch gap 切片通过；仍无跨 runner 重放的持久 event service。

## 1. 持久事件历史

`EventJournal`：

- `<eventsPath>` append-only JSONL，0600，每条 `fsync`。
- 记录 `{runId, attemptId, sequence, event}`。
- 最大 4 MiB；超限保留后一半事件并原子截断。
- `load(afterSequence)` 返回增量；坏行抛 `CORRUPT_EVENT`。
- runner 启动时加载最近 256 条事件到内存，sequence 从文件尾部继续。
- runner 每次 publish 同时写 journal；错误记录到 runner `error` 字段，不静默丢失。

## 2. Launch gap

`LaunchStore`：

- `createIntent`：`launch.json` 原子写，记录 runId/attemptId/nonce/manifest。
- `claim`：`claim.json` 以 `wx` 单写；重复 claim → `LAUNCH_CLAIMED`；nonce 不匹配拒绝。
- `markReady`：runner 写 ready 后标记 `state=ready`。
- `classify(alive, start)`：
  - 无 intent → `unknown`；
  - intent 无 claim → `unknown`（**不自动 relaunch**）；
  - claim + 进程已死 → `interrupted`；
  - claim + start identity 不匹配 → `unknown`（PID reuse）；
  - alive + start 匹配 → `claimed/ready`。

runner 在创建 session 前 claim；重复 spawn 直接 exit 3。host 侧若发现 intent 无 claim，只能登记 unknown 并等待/人工核实，不二次 launch。

## 3. 实测

`tests/integration/launch-gap-event-journal.test.ts`：

1. host 写 launch intent；
2. spawn runner，claim + ready；
3. `classify(true, start)` = ready；
4. 等待持久 `tool_start`，cancel；
5. `events.jsonl` sequence 连续，包含 `tool_start`/`state`；
6. runner SIGKILL 后 `classify(false, start)` = interrupted；
7. 第二次 spawn 同一 manifest → exit 3，不重复执行。

测试总计：**33/33 pass**。

## 4. PTY

- PTY manifest 现在包含 `launchDir`、`nonce`、`runId`、`attemptId`、`eventsPath`。
- launch intent 在 spawn 前创建；runner claim 后写 ready。
- 事件写入持久 journal；事件流仍从 runner 内存/文件 history 按 watermark 重放。
- PTY steer 在 launch/event path 下仍通过。

## 5. 未完成

- 事件历史没有独立持久 event service；跨 runner 重启的订阅仍需重新读取文件/snapshot。
- 4 MiB / 256 条是切片上限，无分片/压缩/背压。
- launch unknown 的 host 自动核实/doctor 流程未实现；目前只分类，不自动处置。
- 无 PID reuse kill proof、TERM/KILL 后代清理、admission/queue/GC。
- launch intent/claim 的跨主机/网络文件系统不支持。
