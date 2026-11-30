# P0-04 closeout evidence

- 日期：2026-11-30
- 状态：待独立复审

## 回归

- `npm test`：127 tests / 127 pass / 0 fail；
- 覆盖：
  - real runner + UDS + controller lease；
  - lease renewal / takeover / stale epoch；
  - durable UDS reconnect / watermark；
  - parent/runner kill 场景；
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

P0-04 的最小 claim/identity/UDS/kill/reconnect 已由产品测试覆盖；等待 reviewer 判定是否可关闭。

## 2026-11-30 reviewer fixes

- `detached-runner.ts` 每次请求重读 `manifest.leasePath`，不再缓存启动时 lease；
- `status` 返回 `runId/attemptId/nonce/pid/start`；
- `reattachDetachedRun` 在构造 handle 前校验 status 的身份字段，不匹配直接 `dead`；
- `npm test` 仍为 127/127 pass。

仍未关闭：§8.2 要求 OS advisory lock；当前为 O_EXCL claim + lease，未实现 advisory lock，需要计划 owner 例外或额外依赖。
