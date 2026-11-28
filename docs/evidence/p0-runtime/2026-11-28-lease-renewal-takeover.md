# Lease renewal 与 controller takeover

- 日期：2026-11-28
- 代码：`src/runtime/lease.ts`、`src/runner/session-runner.ts`、`probes/p0-pty/subagent-extension.ts`
- 测试：`tests/unit/lease.test.ts`、`tests/integration/real-runner-lease.test.ts`
- 证据：`lease-renewal-takeover-tests-2026-11-28.txt`
- 结论：续期与 takeover 切片通过；OS peer 认证、断线接管、launch gap 仍未完成。

## 1. Lease renewal

- `ControllerLeaseStore.acquire(..., { ttlMs })` 写入 `expiresAt`。
- `renew(credentials, ttlMs)` 仅当前 lease/epoch 可续期；更新 `expiresAt`、`renewedAt`，原子写。
- `assertLease` 检查过期：`LEASE_EXPIRED`。
- `startLeaseRenewal(store, credentials, { ttlMs, intervalMs, onError })` 提供定时续期；PTY 使用 60s TTL、20s 间隔。
- runner **每次请求**重新读取 `controller.json`，因此续期后旧客户端继续可用，过期后拒绝。

单元测试：

- 续期延长 `expiresAt`；旧时间点通过、过期时间点拒绝。
- 无效 TTL 拒绝。

## 2. Controller takeover

- `acquire({epoch: 2}, {takeover: true})` 替换更高 epoch；旧 epoch 后续请求得到 `STALE_EPOCH`。
- 旧 `release` 不会删除新 lease（按 leaseId 校验）。
- runner 每请求读取 lease 文件，所以 takeover 后旧 UDS 客户端立即失效，新 epoch 客户端可继续 steer/cancel。

集成测试（真实 runner）：

1. epoch=1 连接，steer `OLD_CONTROLLER` 成功；
2. `renew` 后再次 steer `AFTER_RENEW` 成功；
3. epoch=2 takeover；
4. 旧客户端 abort → `STALE_EPOCH`；
5. 新客户端 steer `NEW_CONTROLLER`、abort → result `cancelled`；
6. runner result 保留三个 steer 消息。

测试总计：**23/23 pass**（control 11 + journal 4 + lease 5 + UDS fake 1 + real runner 2）。

## 3. PTY

- PTY lease 现在 60s TTL，并启动 20s renewal；lease renewal 错误写 canary。
- runner 每请求校验当前 lease；takeover 后旧 controller 不能继续控制。
- PTY steer/stop 在续期代码下仍通过：`steer-delivered`/`cancel-receipt-delivered`/`tool-aborted`/`runtime-terminal`。

## 4. 未完成

- 无 OS peer credential 认证；本地同 UID 进程可伪造 leaseId/epoch。
- 无 lease renewal 失败自动交出/停止执行；只有错误回调。
- 无断线后 controller 重新接管、launch gap、PID reuse、TERM/KILL 后代清理。
- takeover 后旧 runner 身份文件不更新；需要 reconciliation/identity 记录。
- PTY 的 takeover 场景尚未跑真实 UI 用例；当前由 integration test 覆盖。
