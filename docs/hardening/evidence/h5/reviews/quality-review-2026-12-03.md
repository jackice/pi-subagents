# 独立质量/正确性审查（oracle 子代理，2026-12-03）

- 范围：`0d836b7..HEAD`（审查时 HEAD `01dc1c6`）；只读静态审查，未运行故障注入，未逐项用 diff 复核归因。
- 结论：**不建议签收**（权限绕过、持久化失败仍执行、容量泄漏、恢复失效）。
- 运行：`oracle`（openai-codex/gpt-6.1-sol），13 次模型请求，cleanup confirmed。

## 发现（按严重度，原文）

1. **P1 阻断｜精确 attempt 操作绕过 owner/branch 授权** — `src/integration/subagent-tool.ts` 的 `requireAttemptMatch` 只核对 attempt；`status/wait/cancel/steer/resume` 未验证 owner。切换 session 后知道旧 runId/attemptId 即可跨 session 读取/干预/续跑。修法：统一入口先验 session 与 branch 可见性，再校验 attempt。
2. **P1 阻断｜`createMany` 绕过工作区安全策略** — `src/runtime/subagent-service.ts` 的 `createMany` 自建 run，无 `assertWorkspacePolicy`、无 admission；Facade `spawnMany` 可后台/并行写父 cwd。修法：旧入口统一委托 `admitBatch`。
3. **P1 阻断｜初始持久化异常被当 UI 异常吞掉** — `onUpdate`/`emit` 吞异常；queued/starting 的 `RunStore.save` 失败仍会发模型/工具请求；`create` 路径无 admission 兜底。修法：执行前必要持久化改为可失败事务，成功后才 pump。
4. **P1 阻断｜锁竞争即可造成未处理拒绝与槽泄漏** — `releaseSlot` 先置 `slotReleased=true` 再 `capacity.release/markUnknown`（同步锁可抛 `LOCK_HELD`）；异常从 `.finally()` 逃逸为 unhandled rejection，`active` 未递减、不再重试。修法：有界异步重试，成功后才提交释放标记，并捕获最终拒绝。
5. **P1 阻断｜reattach 再次占槽** — `reattach` 调 `reserve` 新建槽；容量满时无法恢复，有空槽则同 attempt 占两槽，claim/release 可能命中旧 token 且返回值被忽略。修法：按精确 ref/token 接管既有 reservation。
6. **P1 阻断｜损坏槽被当空闲覆盖** — `capacity.list` 跳过不可解析文件，`reserveLocked` 随即覆盖该编号；可能覆盖仍有执行者的槽。修法：文件存在即占位，不可验证标 unknown 并报告。
7. **P1 阻断｜RunStore 终态保护仅进程内** — `save` 只比较内存缓存；两进程缓存同一 running attempt 时，后写者可用旧缓存覆盖 succeeded；`queuedCount` 也看不到其他进程新增排队的任务。修法：事务锁内重读并比较 revision/终态；排队检查与准入同锁。现有 T01/T02 覆盖不到。
8. **P1 阻断｜admission 提交后崩溃留下不可恢复成员** — 提交成功、成员 run.json 写入前退出；重启重放只查内存 jobs，缺失成员被过滤仍返回 `created:false`；admission 未存 task/cwd/agent 快照，无法重建。修法：提交点含可恢复成员快照并在启动时对账。
9. **P1 阻断｜SDD 节点唯一性登记晚于执行启动** — `admitBatch` 先 pump，`receiptDispatch` 才登记；两进程可同时通过检查，或 pump 后崩溃再派同节点。修法：节点检查+占用+admission 提交同一事务，之后才 pump。
10. **P1 阻断｜人工确认 cleanup 不释放 unknown 槽** — `releaseSlot` 已标 unknown 且置 `slotReleased`；`confirmCleanup` 只改 run；repair 也保留 unknown。两次即可耗尽默认容量 2。修法：确认后按 ref/token 幂等释放并触发调度。
11. **P1 阻断｜结果采纳未校验形状/归属** — `run-store.adoptResultIfPresent` 把 `result.json` 直接强转；`{}` 被判 succeeded + cleanup confirmed；`null` 抛 TypeError 中断加载。修法：带版本/身份/nonce 的严格 envelope，不合格隔离并保留 unknown。
12. **P2｜审查证据把 cwd 当 Git 根** — `review-package` 用 `--show-toplevel` 仅作显示；哈希用 cwd 拼接仓库相对路径，输出目录边界检查也只相对 cwd → 子目录场景读错文件、证据可写进仓库内。修法：先取并 realpath 顶层目录，统一用于解析/哈希/边界。

## 备注

审查者未运行测试或故障注入，部分结论为静态推断；实施者已逐条核对关键代码位置（`createMany` 自建 run、`releaseSlot` 顺序、`reattach` reserve、`adoptResultIfPresent`、`review-package` root 使用）均属实。
