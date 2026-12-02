# 实施进展（H0 → H1）

按 `dotfiles/docs/pi-subagents/pi-subagents-reliability-task-ui-plan-v1.4.md` 执行。
本文件只记"已完成 / 进行中 / 下一步"，证据在 `docs/hardening/evidence/`。

## H0 基线冻结：完成

- 契约、兼容矩阵、红测、探针：见 `baseline.md`、`compatibility.md`、`task-contract.md`、`probes/h0/`。
- 唯一计划纠错：self-render 的 `outputPad` 由扩展负责（已回改计划 §7.5 / R04）。
- 待用户项：真实 TUI 截图证据、SDD 工作树授权方式、SDD Skill 迁移确认。

## H1-01 RunStore 单一权威：存储层完成，服务层待接

已完成：

| 项 | 交付 |
|---|---|
| 原子写/独占创建/目录 fsync/损坏隔离 | `src/storage/atomic.ts`（wx/0600、fsync、rename、目录 fsync、`DURABILITY_UNCERTAIN`、`writeOnceFile`、安全 ID/symlink 校验） |
| 每 attempt 原子记录为权威 | `src/storage/run-store.ts`：`runs/<runId>/attempts/<attemptId>/run.json` 为权威；`runs.json` 仅派生索引，写失败不影响事实 |
| 按 ref 查询与 attempt 列表 | `get(runId, attemptId)`、`getLatest(runId)`、`listAttempts(runId)`、`list()`（每 run 投影最新 attempt） |
| 损坏/不安全记录 | 隔离到 `subagents/quarantine/` + `corrupt` 报告；symlink/ID 越界拒绝，不静默丢历史 |
| 终态不可被陈旧快照覆盖 | `shouldKeepExisting`：终态优先、revision 单调 |
| 准入记录（write-once） | `src/storage/admission-store.ts`：单批成员 1..4、index 连续唯一、runId 唯一、goal 1024B、模式校验；同请求幂等返回原记录，异摘要 `ADMISSION_CONFLICT`；损坏隔离 |
| 写盘量收敛（H08） | `index.ts`：`onUpdate` 只在 state 变化时落盘；`onPersist` 强制落盘；`onSettled` 不再重复写 |

验收对应：

- T01（两进程各 50 条）+ T01（attempt 可查）+ T02（索引损坏重建、记录隔离、终态保护、路径安全）+ T03（准入 write-once/幂等/冲突/拒绝/隔离）全部为 `node:test` 真实文件断言。
- 全量：`bun run typecheck` 通过；`bun run test` **199 pass / 0 fail / 0 skipped**（原 187 + 新增 12）。

未完成（下一步）：

1. `SubagentService.create/createMany` 改为"先 durable admission 提交，再逐项 pump"；提交失败 → `PERSISTENCE_FAILED` 且模型/工具请求=0；批内部分启动失败保留槽位结果。
2. 父退出时未 claim 队列记 interrupted（与 H1-03 的 claim/lease 一起做）。
3. `restoreStoredRuns` 改为按 `runId+attemptId` 读取权威记录（当前仍走 `list()`，行为等价但未显式按 ref）。
4. H2 会把 `result.json` 采纳收紧为严格 schema + 所有权/nonce 校验（当前保持旧兼容行为以免破坏既有测试）。

## 下一步顺序

H1-02（精确身份与持久化幂等）→ H1-03（容量/锁/回收）→ H1-03a（repair CLI）→ H2。
H1-02 的第一个自包含增量：UUIDv5 namespace + RFC8785 canonical JSON + 摘要/ID 派生 + 黄金向量测试。
