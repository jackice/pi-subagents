# P0-04 closeout evidence

- 日期：2026-11-30
- 状态：**PASS**（P004Reviewer2，2026-11-30）

## 回归

- `npm test`：128 tests / 128 pass / 0 fail；
- 覆盖：
  - real runner + UDS + controller lease；
  - lease renewal / takeover / stale epoch；
  - durable UDS reconnect / watermark；
  - 父进程正常退出的产品测试；父 SIGKILL 由 `probes/p0-d/kill-scenarios-2026-11-28.txt` 覆盖；
  - PID reuse（doctor start identity）；
  - TERM→KILL 后代；
  - orphan process group；
  - socket owner-only 与 widened permission 拒绝。

## 平台限制

- macOS 不提供 Linux `SO_PEERCRED`；当前以以下组合替代：
  - socket 创建为 `0600`；
  - `assertPrivateSocket` 检查 owner uid、socket 类型、group/other 权限；
  - 消息携带 controller leaseId + epoch；
  - lease 文件 `0600`、非 symlink。
- 跨 host 不支持；不在 P0-04 范围。

## 结论

P0-04 的最小 claim/identity/UDS/kill/reconnect 已由产品测试覆盖；独立复审 PASS。

## 2026-11-30 reviewer fixes

- `detached-runner.ts` 每次请求重读 `manifest.leasePath`，不再缓存启动时 lease；
- `status` 返回 `runId/attemptId/nonce/pid/start`；
- `reattachDetachedRun` 在构造 handle 前校验 status 的身份字段，不匹配直接 `dead`；
- `npm test` 仍为 128/128 pass；
- 新增 `detached-backend.test.ts` takeover 用例：真实 `detached-runner.ts` 下旧 epoch 立即 STALE，新 epoch 可 cancel。

锁选型：用户于 2026-11-30 批准 **O_EXCL claim + lease 作为受控例外**（`docs/decisions.md` P0-04-LOCK-01）；不再要求 OS advisory lock 依赖。

原始测试输出：`tests-2026-11-30.txt`（128/128 pass）。
