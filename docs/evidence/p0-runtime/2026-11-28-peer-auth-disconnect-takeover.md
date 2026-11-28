# OS peer auth + disconnect controller takeover

- 日期：2026-11-28
- 代码：`src/transport/peer-auth.ts`、`src/transport/uds.ts`、`src/runtime/lease.ts`、`src/runner/session-runner.ts`
- 测试：`tests/unit/uds-auth.test.ts`、`tests/integration/real-runner-lease.test.ts`
- 证据：`peer-auth-takeover-tests-2026-11-28.txt`
- 结论：**文件系统 OS 边界 + 断线 takeover 切片通过**；不是内核 `getpeereid`。

## 1. OS peer auth

- UDS server 创建 socket 后 `chmod 0600`，并校验：
  - 路径必须是 socket；
  - owner UID 必须是当前 UID；
  - group/other 权限必须为 0。
- UDS client 连接前同样校验 socket owner/mode；宽权限抛 `PEER_AUTH_FAILED`。
- 因而其他 UID 无法通过 0600 socket 连接；同 UID 进程仍是可信模型（与计划的“本地同 UID”一致）。
- 限制：Node/macOS 没有公开 `getsockopt(LOCAL_PEERCRED)` 绑定；本实现没有内核 peer credential 校验，只验证 endpoint 文件权限。同 UID 恶意进程仍可连接。

## 2. 断线后 controller takeover

`tests/integration/real-runner-lease.test.ts` 新增：

1. epoch=1 控制者 steer `BEFORE_DISCONNECT`；
2. 控制器 **断开 UDS 连接**；
3. runner 继续 running，新客户端用同 lease `snapshot` 仍看到 running；
4. epoch=2 takeover；
5. 旧 epoch=1 新连接请求 → `STALE_EPOCH`；
6. epoch=2 控制器 steer `AFTER_TAKEOVER`、cancel；
7. runner result `cancelled`，保留两条 steer。

这说明：

- 控制器断线不终止 runner；
- 同 lease 可在断线后重新读取 snapshot；
- 明确 takeover 后旧 epoch 立即失效，新 epoch 可继续控制。

## 3. 测试

**25/25 pass**：

- control 11
- journal 4
- lease 5
- UDS auth 1
- UDS fake 1
- real runner 3

## 4. 未完成

- 无内核 peer credential（`getpeereid`/`SO_PEERCRED`）；仅 endpoint 文件权限。
- 无 controller 断线检测事件/自动 lease 释放；takeover 必须显式更高 epoch。
- 无 live reconnect 的 event gap 恢复；`snapshot` 仍是恢复源。
- runner 仍单 child、无 admission/queue/GC、无 launch gap/PID reuse/TERM/KILL 后代清理。
- PTY UI 下的 disconnect/takeover 场景未跑；integration 覆盖协议层。
