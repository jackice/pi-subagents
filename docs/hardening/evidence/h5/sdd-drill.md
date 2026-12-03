# 真实用户 SDD Skill 演练（H3 / T73）

日期：2026-12-03。宿主：Pi 1.7.0，macOS arm64，tmux 3.8。
模型：脚本化 faux provider（`faux-h5/faux-1`）；**未发起付费模型请求**。
Skill：`~/.pi/agent/skills/subagent-driven-development/`（真实用户版，复制到临时 agentDir）。
Agents：`~/.pi/agent/agents/*.md`（真实用户版；2026-12-03 备份后已把 spec/quality reviewer 改为只读）。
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

## 用户 Skill / 角色应用（2026-12-03）

已备份后应用：

| 对象 | 备份 | 变更前 sha256 | 变更后 sha256 |
|---|---|---|---|
| `skills/subagent-driven-development/SKILL.md` | `~/.pi/agent/backups/skills/subagent-driven-development.bak-20261203-160155` | `4d1c50db…` | `ddb5a1bb…` |
| `agents/spec-reviewer.md` | `~/.pi/agent/backups/agents/spec-reviewer.md.bak-20261203-160155` | `a46626ab…` | `8c7cb32e…` |
| `agents/quality-reviewer.md` | `~/.pi/agent/backups/agents/quality-reviewer.md.bak-20261203-160155` | `2f68d07f…` | `782dcf1f…` |

- `SKILL.md §1` 改为 `/subagents sdd init + bind`；明确旧 `sdd-workspace` / `task-brief` 不再用于
  运行时 SDD（它们写入的 identity 与运行时冲突）。§2 改为直接读取计划任务段落；§6 恢复改用
  `/subagents sdd status`。
- `spec-reviewer` / `quality-reviewer` 的 `tools` 去掉 `bash`，只保留 `read/grep/find/ls`；
  增加“不运行 bash/git、证据不足给 blocked”的只读边界。
- 本次演练随后直接使用更新后的真实用户 Skill 与真实角色，未再做只读副本替换；结果与上表一致。

仍然保留：`scripts/sdd-workspace` / `scripts/task-brief` 文件与测试用于旧 0.90.0 历史，但新流程不再调用；
如需彻底移除，另行确认。

## 自带测试（2026-12-03）

备份移出 `skills/` 后（`.bak-*` 放在 skills 目录会被 Pi 当成同名 Skill 并产生 collision diagnostics）：

- Python：`/tmp/py314test -m unittest discover -s tests -p 'test_*.py' -v` → **10 tests / OK**，覆盖
  identity 对账、task-brief 中文/围栏/重复编号、review-package 的 staged/unstaged/untracked/
  deleted/rename 与路径/符号链接/FIFO 拒绝。
- Node：`PI_OFFLINE=1 node tests/runtime-smoke.mjs` → `{"status":"pass","live":false}`。
  检查：生产扩展无加载错误；注册的是 `task` 而非旧 `subagent`；`list` 可用；
  `parallel` 与缺 mode/tasks 的 `run` 被执行前校验拒绝；`workflows/task.js` 不存在；
  `SKILL.md` 使用 `/subagents sdd init`；spec/quality reviewer 不含 `bash`。

`tests/runtime-smoke.mjs` 已从旧 `subagent/validate/workflow` 断言迁移为上述 `task` 断言；
旧版本保留在 160155 备份中。
