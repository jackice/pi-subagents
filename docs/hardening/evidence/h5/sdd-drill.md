# 真实用户 SDD Skill 演练（H3 / T73）

日期：2026-12-03。宿主：Pi 1.7.0，macOS arm64，tmux 3.8。
模型：脚本化 faux provider（`faux-h5/faux-1`）；**未发起付费模型请求**。
Skill：`~/.pi/agent/skills/subagent-driven-development/`（真实用户版，复制到临时 agentDir）。
Agents：`~/.pi/agent/agents/*.md`（真实用户版；审查角色按 Skill §2 的强只读建议去掉 `bash`）。
运行器：仓库当前 `bundle/index.js`（本轮代码），真实 Pi TUI 与真实 `/subagents sdd` 命令。

## 场景

临时 Git 仓库 + 独立 linked worktree；计划任务为新增 `sum(a,b)` 与 `node:test`。
流程：

1. `/subagents sdd init drill --worktree <wt>`
2. `/subagents sdd bind drill implement-r1 worker`
3. `/subagents sdd bind drill spec-r1 spec-reviewer`
4. `/subagents sdd bind drill quality-r1 quality-reviewer`
5. 主模型按 Skill 运行时路线：`task.run`(worker, background) → `task.wait` → `bash node --test` → `task.run`(spec+quality, background) → 两次 `task.wait`
6. `/subagents sdd reuse drill spec-r1 <run> <attempt>`（零重执行）
7. 再次派发 `implement-r1`，必须 `SDD_NODE_ALREADY_DISPATCHED`

## 结果（`sdd-drill/`）

| 断言 | 结果 |
|---|---|
| worker 写文件并成功 | `succeeded` / `cleanup=confirmed` |
| 测试 | `node --test sum.test.mjs` → 1 pass / 0 fail |
| spec-reviewer | `succeeded`，`verdict=pass`，`cleanup=confirmed` |
| quality-reviewer | `succeeded`，`verdict=pass`，`cleanup=confirmed` |
| 同节点再次派发 | `SDD_NODE_ALREADY_DISPATCHED`（`SDD_REDISPATCH_REJECTED`） |
| reuse | `reuse.json` 记录原 spec run/attempt；新记录 `modelRequests=0`，`verdict=pass` |
| 屏幕 | `SDD_DRILL_DONE`，无重复卡片/无崩溃 |

证据文件：`screen.txt`、`test.txt`、`bindings.json`、`dispatched.json`、`reuse.json`、`runs.json`、`identity.json`、`result.json`。

## 演练发现并修复

1. **worker 无法 bind**：`schemaForRole` 对所有非审查角色抛错，`/subagents sdd bind ... worker` 失败。
   修复：新增 `schemaForRoleOptional` 与 `NO_SCHEMA_SHA256`；非审查角色以“无 schema”绑定，派发时接受同一 sentinel。
2. **SDD 后台写任务被误拒**：`task.run` 在解析 delivery 之前就做 `needsWorktree`，报 `WORKTREE_REQUIRED`。
   修复：有 `deliveryId` 时由 `resolveDelivery` + service 的绑定工作树校验负责。
3. **detached 审查 verdict 丢失**：后台 runner 的结果信封不带 `verdict`，`AgentRun.verdict` 为 undefined。
   修复：服务对审查角色的 `structured` 用 `reviewVerdictOf` 归一；新增回归。
4. **reuse 被当前 leaf 误拒**：源 run 的 `branchId` 是派发时父 entry，slash 命令用当前 leaf 严格比较导致 `source run belongs to another branch`。
   修复：slash reuse 先验证源锚点在当前分支 ancestry 中，再以源 branch 调用。
5. **reuse 丢失 verdict**：新记录未复制源 verdict；修复并回归。

## 仍未完成的 Skill 迁移缺口

- `SKILL.md §1` 仍要求运行 `scripts/sdd-workspace` / `scripts/task-brief`。`sdd-workspace` 写入的
  `identity.json`（`version/repo/branch/plan/planSha256/base`）与运行时 `SddStore` identity
  （`owner/git/base`）不兼容；两者不能在同一 delivery 上先后执行。本轮演练按 §4 的
  `/subagents sdd init + bind` 路线完成，未修改用户 Skill。建议后续把 §1 改为运行时命令，
  或让脚本写独立文件名；需用户确认后备份并应用。
- 用户 `spec-reviewer`/`quality-reviewer` 带 `bash`，会被并行工作区策略视为写者并拒绝同批
  共享 worktree。本轮按 Skill §2 “需要强只读时只给 read/grep/find/ls” 使用只读副本。
  这是配置/策略差异，未改用户角色。
