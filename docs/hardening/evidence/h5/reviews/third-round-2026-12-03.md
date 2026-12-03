# 第三轮独立复查（2026-12-03）

- `reviewer`：六项核对中 3 项关闭、3 项部分关闭；结论**不可签收**（CI/T29/T47/T73/PTY/性能/registry/签收）。
- `oracle`：11 项中 3 项已修、8 项部分；新增 6 条 P1（B1–B6）。

## 已修（本轮跟进）

| ID | 问题 | 处理 |
|---|---|---|
| B1 | confirmCleanup 后释放失败时重试被 `slotReleased` 提前返回，永久占槽 | 重试对 `cleanup==='confirmed'` 允许继续释放；T08 回归（持锁 400ms 后仍释放成功） |
| B5 | 重建 admission 成员丢 owner/branch → 不可见、下次启动消失 | `rebuildMissingMember` 复制 admission owner；T66 回归 |
| B6 | 损坏槽内部 slot 与文件名不一致可遮蔽另一活跃槽 | `occupancy` 按文件名建表，内部 slot 不一致即视为不可验证占用；T08 回归 |
| B2(部分) | reattach/start 结果路径 nonce | start/在线等待已校验；**reattach 终态与 run-store 采纳仍未传 nonce** |

## 仍未修（P1）

- **B2 剩余**：`reattachDetachedRun` 已有结果分支与 `RunStore.adoptResultIfPresent` 采纳时不校验 nonce（恢复路径可接受伪造结果）。
- **B3**：facade `spawn/spawnMany` 的 admission 重放直接返回成员（未校验 digest/owner/branch）；`cancel`/`confirmCleanup` 未使用 `owned()`；service owner 检查仅在双方 sessionId 都存在时生效。
- **B4**：facade resume 重放摘要取自可变 `previous.attemptId` → 重启后同请求 CONFLICT；task resume/follow_up 重放直接返回 `service.get(runId)` 的最新 attempt，未核对 admission 的初始 attempt 与摘要。

## 仍阻断签收的环境项

CI 首跑、T29/T47/T73 用户 Skill 演练与迁移、真实 PTY/性能（T49/T52/T60/T72）、Gate registry 复验、用户签收与生产替换。
