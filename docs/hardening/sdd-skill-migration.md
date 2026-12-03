# 用户 SDD Skill 迁移草案（H3-03 / T47）

- 目标 Skill：`~/.pi/agent/skills/subagent-driven-development/`（用户版，7369 B SKILL.md，基线写的是 **Pi 1.6.0 / pi-subagents 0.90.0**）
- 现状问题：仍使用 `subagent({action:"validate"|workflow, async, args, reuseFrom})` 与 `workflows/task.js` 的 `runs.run` / `runs.all`；0.1.0 起模型工具只有 `task` 八个 action，**没有** `validate/workflow/async/args/reuseFrom`，也没有 workflow 脚本解释器。
- 本文件只给方案与 diff 草案，**未修改用户目录**。应用前需备份 + 用户确认（计划 §H3-03 第 1 条）。

## 1. 文件清点

| 文件 | 处理 |
|---|---|
| `SKILL.md` | 改 §3/§4/§6：入口改为 `/subagents sdd …` + `task`；删除 `action:"validate"` 与 `async/args` 措辞 |
| `references/execution.md` | **整篇替换**为下文 §4 草案 |
| `workflows/task.js` | 删除（运行时不再有 workflow 脚本入口）；判定逻辑移入 Skill 的显式步骤 |
| `tests/workflow.test.mjs` | 随 `task.js` 一起删除（测试旧解释器） |
| `scripts/review-package`、`scripts/sdd-workspace`、`scripts/task-brief`、`scripts/sdd_common.py` | 保留：父代理侧证据/工作树/任务简报仍有效 |
| `references/validation.md` | 追加"迁移后复跑"一节（见 §6），旧的 0.90.0 验收记录保留为历史 |
| `bootstrap-guide.md`、`implementer-prompt.md`、`tests/runtime-smoke.mjs` | 保留，随后续演练校准 |

## 2. 调用映射（旧 → 新）

| 旧调用 | 新路线 |
|---|---|
| `subagent({action:"validate", workflow})` | 静态校验：`node scripts/check-config.mjs`。不再有 validate action；schema 由运行时按角色固定（审查角色 = `REVIEW_SCHEMA`） |
| `subagent({workflow, phase:"implement", async:true, args})` | `/subagents sdd bind <delivery> implement-r1 worker`，然后 `task.run`（`mode:"background"`，`deliveryId`，`tasks:[{agent:"worker", task, nodeId:"implement-r1"}]`） |
| `runs.all([spec,quality])` | 一个 `task.run` 批次（2 个只读成员，nodeId `spec-r1` / `quality-r1`），`mode:"foreground"` 或 background + 两个 `task.wait` |
| 启动回执当结果 | 收回执后必须 `task.wait {runId, attemptId}` 或 `task.status {runId, attemptId}`；后台 `admitted` 不等于完成 |
| `reuseFrom` | `/subagents sdd reuse <delivery> <nodeId> <runId> <attemptId>`（只引用原成功 attempt，零重执行） |
| `status` 的 `stopCause` / 子运行 | `task.status`；清理状态看 `cleanup`，`unknown` 不得当作完成 |
| 每次调用 `outputSchema` | 模型 `task` 不接受 `outputSchema`：审查角色自动用 `REVIEW_SCHEMA`；worker 的结构化报告改为"任务要求输出 JSON 文本"，由主代理核对 + 写入 progress.md |
| workflow 脚本里的判定函数 `completed()` | 改为主代理显式核对：state=succeeded + cleanup=confirmed + 产物/测试证据；`verdict` 与执行态分开 |

不可迁移项（明确降级，需用户签收）：
- 脚本内的分支/循环判定（`async` 工作流编排）→ 由主代理按 Skill 步骤顺序执行；
- worker 自定义 `outputSchema` 校验 → 仅剩"文本 JSON + 主代理核对"；若必须机器校验，走受信 Facade（支持 `outputSchema`）而不是模型工具。

## 3. `SKILL.md` 修改点（replace 片段）

### §3 生成完整审查证据（保留脚本，补充运行时证据）

```diff
 未提交成果使用明确允许文件集，包含新增文件：
 ...
 无需提交也能审查：不得为使用旧脚本而执行 git add/commit，不使用空的 BASE..HEAD 证明未提交任务通过。把返回的包路径交给 reviewer，避免把全部差异复制到对话。
+
+运行时也会为审查角色（reviewer / spec-reviewer / quality-reviewer）自动生成证据包，
+路径在 attempt 私有目录 `subagents/runs/<runId>/attempts/<attemptId>/review/`，
+并在 child 的 system prompt 中给出包路径、coverage 与 fingerprint。
+证据包只覆盖 Git 可见状态；`coverage: incomplete` 时必须要求 reviewer 返回 `blocked`。
+若执行期间证据指纹变化，运行结果会报 `review evidence changed during execution`，不得当作 PASS。
```

### §4 官方 workflow 入口与判定（整节替换）

```diff
-## 4. 官方 workflow 入口与判定
-
-读取 [执行与恢复指引](references/execution.md)，使用 [两阶段工作流示例](workflows/task.js)。先 `action: "validate"`，外层 `async: true`。依赖步骤 await `runs.run` / `runs.all` 最终结果；不要在内层子调用显式 `async: true` 后把启动回执当结果。
-
-worker 阶段返回后必须由主代理检查文件和测试，生成新审查包，再调用 review 阶段。模板中的 JSON 是模型声明，不替代主代理的证据核对；`ok:true`、退出 0、结构化 done 均不单独证明交付完成。工作流不拥有文件系统或任意宿主命令权限，不把 API 示例包装成第二套调度器。
+## 4. 入口与判定
+
+先由用户在当前交付工作树初始化并绑定节点（受信边界）：
+
+```bash
+/subagents sdd init <deliveryId> --worktree <absolute-linked-worktree>
+/subagents sdd bind <deliveryId> <nodeId> <agentId> [--round rN]
+```
+
+模型侧只用 `task`（8 个 action，无 `validate/workflow/async/args/reuseFrom`）：
+
+```json
+{"action":"run","goal":"实现任务 N","mode":"background","deliveryId":"<deliveryId>",
+ "tasks":[{"agent":"worker","task":"…","name":"Implement","nodeId":"implement-r1"}]}
+```
+
+同一 node 只会派发一次；重复派发返回 `SDD_NODE_ALREADY_DISPATCHED` 和原 ref。
+收回执后用 `task.wait {runId, attemptId}` 取得权威结果；后台 `admitted` 不是完成。
+worker 结束后由主代理核对文件与测试、生成/确认审查证据，再派发审查批次：
+
+```json
+{"action":"run","goal":"独立审查","mode":"foreground","deliveryId":"<deliveryId>",
+ "tasks":[{"agent":"spec-reviewer","task":"…","nodeId":"spec-r1"},
+          {"agent":"quality-reviewer","task":"…","nodeId":"quality-r1"}]}
+```
+
+审查 verdict 由运行时 `REVIEW_SCHEMA` 解析（pass/fail/blocked）；执行 succeeded 不等于 PASS。
+恢复用 `/subagents sdd status <deliveryId>` 取原 ref；已成功且 cleanup confirmed 的节点用
+`/subagents sdd reuse <deliveryId> <nodeId> <runId> <attemptId>` 引用，不重跑。
```

### §6 持久进度（字段补充）

```diff
-主代理在交付目录维护 `progress.md`，每条任务记录：任务号、状态、runId、允许文件、起始 BASE、产物/审查包、测试命令和结果、spec/quality 结论、未解决项。
+主代理在交付目录维护 `progress.md`，每条任务记录：任务号、状态、deliveryId、nodeId、runId/attemptId、允许文件、起始 BASE、产物/审查包、测试命令和结果、spec/quality 结论、未解决项。
```

## 4. `references/execution.md` 替换草案（全文）

```markdown
# 执行、异常与恢复

## 单一运行协议

基线：Pi 1.7（最低端 1.6.1）/ pi-subagents 0.1.0。模型工具只有 `task`：
`list | run | status | wait | cancel | steer | resume | follow_up`。

开始前（用户显式、受信）：

```bash
/subagents sdd init <deliveryId> --worktree <absolute-linked-worktree>
/subagents sdd bind <deliveryId> implement-r1 worker
/subagents sdd bind <deliveryId> spec-r1 spec-reviewer
/subagents sdd bind <deliveryId> quality-r1 quality-reviewer
```

派发实施（后台）：

```json
{"action":"run","goal":"<目标>","mode":"background","deliveryId":"<id>",
 "tasks":[{"agent":"worker","task":"<任务+约束>","name":"Implement","nodeId":"implement-r1"}]}
```

- 回执里的 `items[].ref` 是权威定位；`outcome.kind==="admitted"` 只表示已准入。
- 用 `task.wait {runId, attemptId}` 取最终结果；`unavailable` 不是 interrupted，也不等于失败。
- 主代理随后亲自核对文件与测试，并生成本轮审查证据（`scripts/review-package`），
  同时运行时会为审查角色自动生成 attempt 私有证据包并在 prompt 中给出路径与覆盖率。

派发审查（前台批次，顺序即返回顺序）：

```json
{"action":"run","goal":"独立审查","mode":"foreground","deliveryId":"<id>",
 "tasks":[{"agent":"spec-reviewer","task":"<只读核对规格>","nodeId":"spec-r1"},
          {"agent":"quality-reviewer","task":"<只读核对质量>","nodeId":"quality-r1"}]}
```

- 审查 verdict（pass/fail/blocked）与执行状态两轴；`succeeded` 不代表 PASS。
- 无结构化 verdict（例如自定义 reviewer 的输出 schema 不同）显示 `Review: unverified`，不得当 PASS。
- `coverage: incomplete` 或证据指纹在运行中变化时，必须重新审查，不得复用旧结论。

## 判定

1. `state==="succeeded"` 且 `cleanup==="confirmed"`；
2. 主代理核对实际产物与测试命令结果；
3. 审查 verdict 为 `pass`，且证据覆盖完整、fingerprint 未变化；
4. 三条同时成立才写入 progress.md 的完成记录。

`ok:true`、退出 0、`admitted`、模型自述 done、BLOCKED 的模型自述均不单独构成完成。

## 预算与失败

- 单次推理预算、上下文剩余、账户额度、任务预算分开核对；来源未确认时记录"模型报告，来源未确认"。
- 旧写者已结束且无已确认限额/禁令时，最多一次按原角色/模型/thinking 缩小任务独立验证；再次失败暂停该步骤，不循环重派。
- 不得为绕过限制更换模型、角色或外部 CLI。

## 恢复

1. `/subagents sdd status <deliveryId>` 查看节点、绑定、派发 ref 与 reuse 引用；
2. 仍 live：`task.wait` 或现有 Dashboard/Inspector reattach；
3. interrupted/failed/cancelled 且 cleanup confirmed：`task.resume`（明确新指令）或重新绑定新 round 节点；
4. 已成功且证据匹配：`/subagents sdd reuse <deliveryId> <nodeId> <runId> <attemptId>`；
   证据不匹配 → `NOT_REUSABLE`，显式开新 round（如 `quality-r2`），不得沿用旧 verdict；
5. 用户主动停止不自动恢复；未知 cleanup 不得复用，按 `/subagents doctor` 提示离线维修。
```

## 5. 应用步骤（用户确认后）

```bash
SK=~/.pi/agent/skills/subagent-driven-development
cp -R "$SK" "$SK.bak-$(date +%Y%m%d-%H%M%S)"
# 1) 写入 §4 的 execution.md 全文
# 2) 按 §3 的 diff 修改 SKILL.md（三处）
# 3) 删除 workflows/task.js 与 tests/workflow.test.mjs
# 4) 追加 references/validation.md 的"迁移后复跑"
```

回滚：`rm -rf "$SK" && mv "$SK.bak-*" "$SK"`；`.pi/sdd` 产物与用户未提交成果一律保留。

## 6. 迁移后验收（T29/T47/T73）

1. 真实 Skill 入口：全新 delivery 上 `init`+`bind` 后，模型收到 `task` 工具并成功派发 worker。
2. 同节点二次派发被拒（`SDD_NODE_ALREADY_DISPATCHED`），`backend.start` 计数不变。
3. 审查批次返回顺序 = 输入顺序；`fail`/`blocked` 不产生 PASS；证据漂移时结果报错。
4. 重启后 `/subagents sdd status` 能取回原 ref；`reuse` 零执行且要求证据匹配。
5. 旧 `validate/workflow` 调用在迁移后不再出现（`rg "action: *\"validate\"|workflow:" <skill>` 为空）。

## 7. 已知限制

- 模型路径没有 per-call `outputSchema`；需要机器校验的结构化输出只能走受信 Facade。
- 审查证据只覆盖 Git 可见状态；`.pi/sdd`、未跟踪的二进制超限文件会标 `coverage: incomplete`。
- 本迁移不引入 workflow 解释器、不自动创建 worktree、不自动 merge/commit。

## 8. 2026-12-03 实际应用

用户确认后已备份并应用：

- `~/.pi/agent/backups/skills/subagent-driven-development.bak-20261203-160155`
- `~/.pi/agent/backups/agents/spec-reviewer.md.bak-20261203-160155`
- `~/.pi/agent/backups/agents/quality-reviewer.md.bak-20261203-160155`

备份目录放在 `skills/` 之外，避免 Pi 把 `.bak-*` 识别为同名 Skill 并报 collision。

实际变更：

1. `SKILL.md §1` 改为 `/subagents sdd init + bind`；`§2` 直接读取计划任务段落；
   `§6` 恢复改用 `/subagents sdd status`。
2. 明确旧 `scripts/sdd-workspace` / `scripts/task-brief` 不用于运行时 SDD：
   其 `identity.json` 与运行时 `SddStore` identity 冲突；脚本与测试保留仅为旧 0.90.0 历史。
3. `spec-reviewer` / `quality-reviewer` 改为 `read, grep, find, ls`，并增加只读边界
   （不运行 bash/git，证据不足给 blocked）。

验收：`evidence/h5/sdd-drill.md` 的真实用户 Skill 演练在更新后再次通过
（worker、测试、两项 review pass、reuse 零重执行、重复派发拒绝）；Skill 自带 Python 10/10 与
runtime smoke 通过（smoke 已迁移到 `task` 工具断言）。

回滚：

```bash
rm -rf ~/.pi/agent/skills/subagent-driven-development
mv ~/.pi/agent/backups/skills/subagent-driven-development.bak-20261203-160155 ~/.pi/agent/skills/subagent-driven-development
mv ~/.pi/agent/backups/agents/spec-reviewer.md.bak-20261203-160155 ~/.pi/agent/agents/spec-reviewer.md
mv ~/.pi/agent/backups/agents/quality-reviewer.md.bak-20261203-160155 ~/.pi/agent/agents/quality-reviewer.md
```
