# 第三轮独立复查（2026-12-03）

- `reviewer`：六项核对中 3 项关闭、3 项部分关闭；结论**不可签收**（CI/T29/T47/T73/PTY/性能/registry/签收）。
- `oracle`：11 项中 3 项已修、8 项部分；新增 6 条 P1（B1–B6）。

## 已修（本轮跟进）

| ID | 问题 | 处理 |
|---|---|---|
| B1 | confirmCleanup 后释放失败时重试被 `slotReleased` 提前返回，永久占槽 | 重试对 `cleanup==='confirmed'` 允许继续释放；T08 回归（持锁 400ms 后仍释放成功） |
| B5 | 重建 admission 成员丢 owner/branch → 不可见、下次启动消失 | `rebuildMissingMember` 复制 admission owner；T66 回归 |
| B6 | 损坏槽内部 slot 与文件名不一致可遮蔽另一活跃槽 | `occupancy` 按文件名建表，内部 slot 不一致即视为不可验证占用；T08 回归 |
| B2 | 恢复路径 nonce | 已修：`reattachDetachedRun` 与 `RunStore.adoptResultIfPresent` 都读取 manifest nonce 后校验；无 manifest nonce 的已有结果按 unknown 处理；T02 回归（伪造 nonce 不采纳、正确 nonce 采纳） |

## 已修（B3/B4）

| ID | 处理 |
|---|---|
| B3 | facade `spawn/spawnMany` 重放校验 `requestDigest`（不符 `CONFLICT`）与 admission owner（不符 `FORBIDDEN`）；`cancel`/`confirmCleanup` 改用 `owned()`（session+branch）；service 重放在 admission 有 owner 而请求无 owner 时也拒绝 |
| B4 | facade resume 摘要改为不可变字段 `{method, runId, task, mode}`（不再依赖会变化的源 attempt）；task resume/follow_up 重放要求 `live.attemptId === member.initialAttemptId`，否则 `REPLAY_UNAVAILABLE`，不再返回最新 attempt |

补充：B3/B4 已补独立红测 —— facade `spawn` 重放异摘要 → `CONFLICT`、异 owner → `FORBIDDEN`；task resume 重放时 run 已前进到其它 attempt → `REPLAY_UNAVAILABLE`。

## 仍阻断签收的环境项

CI 首跑、T29/T47/T73 用户 Skill 演练与迁移、真实 PTY/性能（T49/T52/T60/T72）、Gate registry 复验、用户签收与生产替换。
