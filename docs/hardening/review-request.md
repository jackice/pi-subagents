# 独立审查请求（候选 `acf31eb`）

> 目的：让独立 reviewer 按计划门禁审查**证据本身**，而不是只看测试数字。实施者自检已完成，不能替代本次审查。

## 0. 候选快照

| 项 | 值 |
|---|---|
| 仓库 | `~/dev/src/github.com/jackice/pi-subagents`（GitHub: jackice/pi-subagents） |
| 提交范围 | `0d836b7..acf31eb`（33 个提交） |
| 版本 | `@jackice/pi-subagents` 0.1.0（候选 tarball sha256 `230b5acb1a84446cc7be2e87846d9755e9fab95dc8363d15367cafdf29593b91`） |
| 门禁 | `bun run verify:release` → `pass:true`，291 tests / 0 fail / 0 skipped，**121 mandatory 全执行通过**；报告 `docs/hardening/evidence/h5/release-report-review.json` |
| 规模 | 138 files changed，+10430 / −5260（其中 −5260 主要是删除包内 7 份 Skill） |

## 1. 必读（按顺序，约 30 分钟）

1. `docs/hardening/release-evidence.md` —— 证据汇总、未完成项、残余风险（**请先质疑 §6 是否有被掩盖的阻断项**）。
2. `docs/hardening/baseline.md` + `compatibility.md` —— H0 实测与计划纠错（`outputPad` 归属反证）。
3. 核心实现：
   - `src/storage/{atomic,run-store,admission-store}.ts`
   - `src/runtime/{identity,lock,capacity,claim,repair}.ts`、`src/repair-cli.ts`
   - `src/runtime/subagent-service.ts`（`admitBatch`/`reuse`/`pump`/`releaseSlot`）
   - `src/runtime/sdk-backend.ts`（prepare/ready、allowlist/来源、usage 归因、review evidence 注入与复核）
   - `src/integration/{tool-schema,subagent-tool,delegation,review-package,sdd,sdd-command}.ts`
   - `src/ui/{format,hud,tool-card,dashboard,inspector}.ts`
4. 测试（按门禁 ID 对照）：`rg -l "\[T(0[1-9]|[1-7][0-9])\]" tests`。
5. 发布工具链：`scripts/verify-release.mjs`、`.github/workflows/ci.yml`。

## 2. 请重点质疑的 6 个高风险点

1. **崩溃恢复闭环**：stale 锁 + unknown 槽只能靠 `pi-subagents-repair`（候选包才带）。回滚顺序、离线前提、`--force-unknown-lock` 的边界是否足够？是否存在"无 CLI 可用即永久停摆"的路径？（`src/runtime/repair.ts`、`lock.ts`、`capacity.ts`）
2. **准入单一权威**：`admitBatch` 提交失败 → 零 job；批内注册失败只失败该项。是否存在第二条派发路径（facade/CLI/SDD/chain）绕过 admission 或绕过 token 释放规则？
3. **幂等身份**：UUIDv5 tuple 与 `resolveTaskOrigin` 是否在所有入口（tool/facade/SDD/resume/control）都成立？`getBranch()` 逆序匹配在 `/tree`、compaction、fork 后是否有误判？
4. **usage 归因**：`messagesSince` 用对象身份排除基线；resume/compaction 会不会把历史算进本轮，或漏计本轮？（`sdk-backend.ts` 的 `captureMessageBaseline/usageSince`）
5. **两轴语义**：执行 state 与业务 verdict 是否在所有路径（tool 收据、service 终态、UI、SDD）都不互相污染？`admitted`/`unknown` 是否可能显示为成功？
6. **UI 与宿主契约**：`renderShell:"self"` 下扩展自行应用 `outputPad`、call 在 result 后返回 `[]`；是否与 Pi 1.6.1/1.7.0 真实行为一致（见 `probes/h0/host-renderer-probe.mjs` 输出），有没有在别处又引入宿主 padding 假设？

## 3. 计划门禁对照表（请逐项判定 pass/fail/证据不足）

| 门禁 | 期望证据 | 本候选 |
|---|---|---|
| G-H1+H2 | T01–T23、T64 真实跨进程/故障/锁/runner claim | T01/T02/T03/T05/T08/T09/T10/T12/T18/T20/T64 均通过；T11/T13/T14/T17 由现有集成用例覆盖（请核对） |
| G-H3 | T24–T30、T40–T48、T55–T58、T73 | T25/T27/T40/T45/T55/T56/T57/T58 通过；**T29/T47/T73 真实用户 Skill 演练未做** |
| G-H4 | T31–T35、T49–T54、T59–T61、T68/T69/T71/T72 | T31/T34/T49/T53 本地渲染层通过；**真实 PTY/视觉/性能未做** |
| G-H5 | T36–T39、T62–T64、T74 | T62/T64（含 packed）通过；**CI 首次实跑、T74 完整发布未做** |

## 4. 明确未完成（不要签收为通过）

- CI 首次实跑（ubuntu + macos）；
- 真实 TUI/PTY 与性能预算（T49/T52/T60/T72）；
- Gate 新版发布 registry 后复验；
- 用户 SDD Skill 迁移应用；
- 独立 reviewer（本文件）+ 用户签收；
- 生产替换（需用户批准）。

## 5. 已有反证与已修缺陷（请复核修复是否充分）

- H0 反证：self 渲染的 `outputPad` 由扩展负责（计划 §7.5/R04 已回改）。
- packed 组合发现：硬链接锁获取成功后遗留 `*.tmp`（已修 + T64 回归测试）。
- 已知 flake：`real-runner-lease` 并行全量偶发超时（单跑/连续全量通过），根因未定位。

## 6. 建议评审命令

```bash
cd ~/dev/src/github.com/jackice/pi-subagents
bun run verify:release                 # 291 tests + 121 mandatory + pack
node probes/h0/host-renderer-probe.mjs # 真实宿主 self-render 行为
node probes/h0/red-tests.mjs           # H0 红测（部分仍红：未修项）
git diff 0d836b7..HEAD -- src index.ts # 实现面
```
