# P0-A 配置与 SDD 迁移清单

- 日期：2026-11-27
- 数据源：`~/.pi/agent/settings.json`、`~/.pi/agent/agents/*.md`、已装 `pi-subagents@0.90.0` 内置 agents、`~/.pi/agent/skills/subagent-driven-development/`、本机会话记录。
- 结构化快照：`docs/migration-effective.json`。
- 结论：**没有任何角色被冻结为可迁移通过**；下表 blocker 必须由用户逐项决定，或由后续 P0/P1 探针证明。

## 1. 角色总数与来源

- `subagents.agentOverrides`：实际 **10** 个角色。
- 用户 agents 文件：实际 **7** 个（`architect`、`planner`、`worker`、`tester`、`spec-reviewer`、`quality-reviewer`、`integrator`）。
- 其余 3 个 override 角色来自包内置定义：`reviewer`、`evidence-auditor`、`oracle`。
- 不存在 `7 + 10 = 17` 个角色；10 个 override 已覆盖全部用户角色和 3 个内置角色。
- 未发现项目级 `.pi/agents`；`zed/.agents` 不是 Pi 项目 agent 目录。

## 2. 逐角色映射

| 旧 ID | 新 canonical ID | 模型 / thinking | 实际工具 | 上下文 | prompt 模式 | 状态 |
|---|---|---|---|---|---|---|
| reviewer | reviewer | luna / high | read,grep,find,ls,**watchdog_diff**,**contact_supervisor** | project=true, global=false, skills=false, fresh | replace | blocked：非原生工具 |
| evidence-auditor | evidence-auditor | luna / high | read,**web_search**,**fetch_content**,**get_search_content**,**source_check** | project=true, global=false, skills=false, fresh | replace | blocked：扩展工具 |
| oracle | oracle | sol / high | read,grep,find,ls,bash | project=true, global=false, skills=false, **fork** | replace | blocked：fork + bash |
| architect | architect | sol / high | read,grep,find,ls,bash | project=true, global=true, skills=false, fresh | append | blocked：append + bash |
| planner | planner | sol / high | read,grep,find,ls,bash | project=true, global=true, skills=false, fresh | append | blocked：append + bash |
| worker | worker | luna / low | read,grep,find,ls,bash,edit,write | project=true, global=true, skills=false, fresh | append | blocked：append + 写/Bash |
| tester | tester | luna / low | read,grep,find,ls,bash,edit,write | project=true, global=true, skills=false, fresh | append | blocked：append + 写/Bash |
| spec-reviewer | spec-reviewer | sol / medium | read,grep,find,ls,bash | project=true, global=true, skills=false, fresh | append | blocked：append + bash |
| quality-reviewer | quality-reviewer | sol / high | read,grep,find,ls,bash | project=true, global=true, skills=false, fresh | append | blocked：append + bash |
| integrator | integrator | luna / low | read,grep,find,ls,bash | project=true, global=true, skills=false, fresh | append | blocked：append + bash |

模型均来自 `agentOverrides`；thinking 亦来自 override（用户 agents 文件自身没有 model/thinking）。

## 3. 全局配置映射

| 旧配置 | 新 canonical | 等价性 |
|---|---|---|
| `defaultModel: openai-codex/gpt-6-luna` | 无全局默认，逐角色 model | 10 个角色都已被 override 固定模型，实际无角色依赖全局默认；仍记录 |
| `defaultThinking: medium` | 逐角色 thinking | 10 个角色均已 override |
| `modelScope.enforce=true, strict=true` | `modelScope.byAgent.allowedModels` | 使用列表均为精确 `provider/model`，无 wildcard，可表达；`strict` 的拒绝语义需 P1 探针 |
| `modelScope.agents.<role>.allow` | `byAgent.<role>.allowedModels` | 10 个角色一一对应；无全局 allow |
| `asyncByDefault` 未设置（上游默认 true） | `defaultMode` 与物理后端分离 | 不能把 `async` 等同 `background` 进程；P0-F 冻结 |
| `defaultContext` 未设置（fresh），worker/spec/quality 显式 fresh | `context.mode=fresh` | oracle 的 fork 无法表达 |
| `inheritProjectContext=true`（10/10） | `context.inheritProjectContext` | 可表达 |
| `inheritGlobalContext`：7 个用户角色 true，3 个内置角色缺省 false | `context.inheritGlobalContext` | 可表达；迁移必须保留角色差异，不能统一为 true |
| `inheritSkills=false`（10/10） | `context.inheritSkills=false` | 可表达 |
| 旧 `skills: [...]` | `skills.required/optional` | 旧语义是按需加载 metadata；默认映射为 **optional**，required 待用户确认 |
| `systemPromptMode: append`（7 个用户角色） | 无字段 | **不可表达**；v1 默认剥离 ambient system prompt |
| `extensions` 未设置 | `extensions=[]` 默认 | 上游 background 子会话继承 ambient extensions，foreground 不继承；v1 默认都不加载 |
| `approvalGate.guard=uv` | Gate 配置复制 | 旧 Gate 实际 **0.2.0**，需重验 |
| `autoResume` 未设置（上游默认 true） | 不做自动恢复 | **行为差异**，SDD 恢复必须由用户显式触发 |
| `agentOverrides.*.disabled` 未使用 | 无 | — |

## 4. 迁移 blocker（需用户决定）

1. **非原生工具**：`watchdog_diff`、`contact_supervisor`、`web_search`、`fetch_content`、`get_search_content`、`source_check` 在 v1 没有受信 provider 契约。选项：删除工具并接受能力下降；登记并验证具体扩展；或保留旧角色不迁移。
2. **fork 上下文**：`oracle` 实际 `defaultContext=fork`。v1 `AgentDefinitionV1` 只有 `fresh`。选项：降级为 fresh（需用户明确签收），或把 fork 纳入范围并重开 P0-B 探针。
3. **systemPromptMode append**：7 个用户角色依赖 Pi 基础 prompt。v1 默认剥离 ambient SYSTEM/APPEND_SYSTEM。选项：接受 replace，或新增 canonical 字段并完成上下文等价探针。
4. **写/Bash 授权**：worker/tester 需要 `allowWrites` + `allowBash`；oracle/architect/planner/spec-reviewer/quality-reviewer/integrator 也实际拥有 bash。新配置必须显式保留或收窄，不能静默变化。
5. **Skills required/optional**：当前列表按需读取；若改为 required 预加载会改变 prompt 和 token 使用。默认 optional，required 由用户逐项确认。
6. **ambient extensions**：旧后台子会话会加载用户已装扩展；v1 默认无 ambient。影响 reviewer/evidence-auditor 以及任何依赖扩展工具的角色。
7. **autoResume / auto-wake**：旧包默认自动恢复中断 workflow；v1 默认不自动恢复。必须确认是否依赖。

## 5. SDD / workflow / chain 清单

实际文件（`~/.pi/agent/skills/subagent-driven-development/`）：

| 文件 | 事实 |
|---|---|
| `SKILL.md` | §4 明确要求先 `action:"validate"`、外层 `async:true`，依赖 `runs.run`/`runs.all` 最终结果；worker 返回后主代理核验再 review |
| `references/execution.md` | 恢复依赖 runtime-replaced/owner-exited 的官方 resume 或 `reuseFrom`；running/unknown writer 不得重派 |
| `workflows/task.js` | 使用 `runs.run`（worker）、`runs.all`（双 reviewer）、固定 outputSchema、`context:"fresh"`、`worktree:false`；`completed()` 消费 `ok/state/stopped/detached/interrupted/structuredOutput` |
| `tests/workflow.test.mjs` | 本机复跑 **14 pass / 0 fail** |
| `scripts/` | `sdd-workspace`、`task-brief`、`review-package`、`check-config.mjs`、`sdd_common.py` |

v1.3 映射结论保持有效：`ok/stopped/detached/interrupted/structuredOutput/reuseFrom` 必须由新判别联合或经验证的 adapter 等价实现；不能生成猜测布尔值。`reuseFrom` 必须绑定原 runId+attemptId 与稳定 correlation，不能让模型自由传入。

## 6. 本机会话实际调用证据

对 1110 个会话 JSONL 解析真实 `subagent` tool call（仅统计结构化 tool call，不统计引用文本）：

| 指标 | 值 |
|---|---|
| 总调用 | 378（36 个会话文件） |
| `run` | 229 |
| `workflow` | 44 |
| `status` | 36 |
| `resume` | 25 |
| `steer` | 13 |
| `list` | 10 |
| `guide` | 7 |
| `models` | 5 |
| `stop` | 2 |
| `doctor` | 2 |
| 其他（kill/dismiss/interrupt/watchdog.check/lane.status） | 各 1 |
| 显式 `async` 字段 | 116 |
| `worktree` 字段 | 30 |
| `outputSchema` | 0 个真实 tool call（SDD 在 workflow 脚本内部使用） |
| 真实 `reuseFrom` tool 参数 | 0 |
| 含 `reuseFrom` 文本的会话 | 21（多为 SDD 文档/上下文引用） |

结论：实际高频路径是 `run` + `workflow` + `status` + `resume` + `steer`；后台、恢复、控制、worktree 都必须在 R1a/R1b 覆盖。`reuseFrom` 虽无直接模型调用，但 SDD 设计依赖，不能按“未使用”删除。

## 7. 技能资源

| Skill | SKILL.md SHA256 | 备注 |
|---|---|---|
| brainstorming | `bbbfb2a328a982dbc4e8e2d21dc9e86b2c63e097b5da80d25b3c420396470050` | 写入 `docs/superpowers/specs/`，交互式设计 |
| writing-plans | `b64557c4513b1bd7752bb7c7853c1f6304ead805e44b604174a4f38b1883c1e8` | 引用了 `subagent-driven-development` 执行 |
| test-driven-development | `b5b4717b8b761cce15a6cfe9022e33fd959e0894c0c39d72c9cb49c23486c10e` | 无 bootstrap 命中 |
| systematic-debugging | `3b20719eca4f0461cb51a195221320d775dcf03b6859271066a03a5132a6ce7a` | 含 `superpowers:test-driven-development` 等技能名引用，P5 需适配 |
| verification-before-completion | `ea52d15aabaf72bc6b558efe2c126f161b53961090ddcd712000273bfe8c7b6c` | 无 bootstrap 命中 |
| requesting-code-review | `1d50e184a22b68f0a24ed97bb9a4bc05528215cfa92155ea068dc7f8bc058b0d` | 不是独立 fresh reviewer 的等价物 |
| receiving-code-review | `647036bbdab7bf2317e14e079595e984c9030f64295e2b4c0fb57dbeb48f25dd` | 处理评审反馈，不是 reviewer 模板 |

未发现 Superpowers 全局 bootstrap 阻塞；`using-superpowers` 已有 `SUBAGENT-STOP` 适配。P0-07/P5-01 仍需逐项验证引用文件、许可证与工具命名。

## 8. 结论

- 角色、模型、thinking、工具、上下文和 SDD 依赖已完成 P0-A 静态清点。
- 所有 10 个角色都存在至少一个未关闭的迁移差异；当前没有可冻结的 canonical 生产契约。
- 下一步：用户先决定 §4 的 7 类 blocker 与 U01–U08；随后 P0-B 用固定 Pi 1.6.1 executable 验证 SDK/工具/恢复，P0-E 验证 SDD 工作树与结构化判定。
