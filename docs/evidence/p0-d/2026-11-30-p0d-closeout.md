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
