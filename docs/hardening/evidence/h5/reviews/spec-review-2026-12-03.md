# 独立规格审查（reviewer 子代理，2026-12-03）

- 范围：`0d836b7..HEAD`（审查时 HEAD `01dc1c6`）；只读；未修改文件。
- 结论：**不建议签收**（门禁未完成 + 准入旁路 + unknown 槽无法经维修释放）。
- 运行：`reviewer`（openai-codex/gpt-6-luna），8 次模型请求，cleanup confirmed。

## 门禁矩阵（原文结论）

| 门禁 | 判定 | 证据与缺口 |
|---|---|---|
| G-H1+H2 | 证据不足 | 有 `[T01]`、`[T02]`、`[T03]`、`[T05]`、`[T08]`、`[T09]`、`[T10]`、`[T12]`、`[T18]`、`[T20]`、`[T64]`；请求称由集成用例覆盖的 T11/T13/T14/T17 在 `tests/` 中无对应标记；源码存在 `create`/`createMany` 直派发入口，测试总数不能证明 admission 是唯一入口 |
| G-H3 | 证据不足 | 有 `[T25]`、`[T27]`、`[T40]`、`[T45]`、`[T55]`–`[T58]`；T29/T47/T73 用户 Skill 演练未做，`tests/` 无这些 ID |
| G-H4 | 证据不足 | `[T49]`（渲染层 outputPad）、`[T53]`、`[T34]` 有本地证据；T49/T52/T60/T72 实机验收仍 pending |
| G-H5 | 证据不足 | `[T62]`/`[T64]`、packed 通过；T74 无测试标记；CI 首跑 pending；`release-evidence.md` 写 mandatory 120 与报告 121 口径不一致 |

## 阻断 / 高风险发现

1. **准入不是单一权威；存在直派发旁路**：`src/api/facade.ts:119,156,184` 走 `service.create`/`createMany`；`src/integration/sdd.ts:127` 直接 `service.create`，绕过 `admitBatch` 的提交/幂等。**阻断**。建议收敛到 admission API 并补覆盖测试。
2. **unknown 槽没有可完成的维修释放闭环**：`src/runtime/repair.ts` 只释放 `release-unstarted`；`src/repair-cli.ts` 的 `--confirm-cleanup` 仅校验并打印证据，未传给 `applyRepair`；`subagent-service.confirmCleanup` 只改 run。容量被 unknown 占满时无法解除。**阻断**。
3. **幂等身份覆盖不完整**：facade/SDD 直派发无 persisted tool-call 身份验证，同时绕过准入。
4. **usage 归因真实宿主覆盖不足**：`[T25]` 有单测，缺真实 resume/compaction 证据。
5. **两轴状态本地证据好，端到端不足**（真实 PTY 未做）。
6. **`outputPad` 修复方向与反证一致**，但仅本地层验证。

## 未完成清单（原文）

CI 首跑与工件；T49/T52/T60/T72 真实 PTY/性能；T29/T47/T73 用户 Skill 演练与迁移确认；Gate registry 复验与 T74；unknown 槽释放闭环与入口收敛；真实付费模型未授权；用户签收与生产替换未完成。

## 跟进（2026-12-03 修复后）

- 准入旁路：`task` / facade `spawn`/`spawnMany`/`resume`/`followUp` / SDD coordinator 已全部收敛到 `admitBatch`。
- unknown 槽释放：`confirmCleanup` 按 ref/token 幂等释放并恢复调度；损坏槽保留并在 repair 中报告。
- 测试标记：T11/T13/T14/T15/T17/T74 已标注并通过；mandatory 由 121 增至 147。
- 仍待：CI 首跑、真实 PTY/性能、Skill 迁移与用户签收。
