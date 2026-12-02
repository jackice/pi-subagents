# H0 基线冻结（pi-subagents reliability / task / UI v1.4）

- 记录时间：2026-12-02
- 计划基线：`dotfiles/docs/pi-subagents/pi-subagents-reliability-task-ui-plan-v1.4.md`
- 结论：H0 短探针全部通过；发现 **1 处计划文本与源码不符（self-render 的 outputPad 归属）**，已在本文件 §6 给出反证，R04 需要按反证修正。其余 H0 门禁所需事实均可执行。
- 未做：真实 Ghostty/tmux TUI 截图对照、用户截图 PTY 原始证据、真实付费模型验收（均需用户在场或明确许可）。

## 1. 快照与环境（H0-01）

| 项 | 值 |
|---|---|
| Subagents checkout | `/Users/jackice/dev/src/github.com/jackice/pi-subagents` @ `0d836b7167b331f74e0c74685706d1ec5f9a3a2c`（`main`，工作树干净） |
| 与源码基线差异 | `git diff 8914232 0d836b7` 仅 5 个文件：`README.md`、`docs/evidence/p6/2026-12-02-npm-production.md`、`...-production-subagent.md`、`docs/final-delivery.md`、`docs/implementation-status.md`；**无 src/index/tests/package.json 改动**，计划第 18 行陈述成立 |
| 生产安装（真实宿主） | `~/.pi/agent/npm/node_modules/@jackice/pi-subagents` 0.1.0；`bundle/index.js` sha256 `a8d5be7f6735dfdc0caced11298be5f033ec2d9b58da9c63386e640a8d891804`，`bundle/detached-runner.js` sha256 `b319cbc1227c9b7b0179d3454ab7c63990178e060fe07170563771a222f97c72` |
| Pi | `pi` 1.7.0（`~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent`）；1.6.1 在 bun cache 可离线安装 |
| Node / Bun | Node v25.9.0；Bun 1.3.14 |
| OS / arch | macOS 26.7.3 / arm64 |
| 生产同装包 | pi-ui 0.9.3（无 peerDependencies）、pi-tool-ui 1.2.6、pi-approval-gate 0.2.0 |
| CI | `.github/workflows/ci.yml`：`ubuntu-latest` + `setup-bun`，**无 Node setup**、无 macOS job（计划第 632 行的描述仍成立） |

用户配置（脱敏，仅形状）：
- `~/.pi/agent/settings.json` 存在 `subagents.defaultModel/defaultThinking/modelScope/agentOverrides`；`agentOverrides` **10 项**（reviewer、evidence-auditor、oracle、architect、planner、worker、tester、spec-reviewer、quality-reviewer、integrator）。
- 无任何 `subagents.*` 容量/队列配置项 → 容量 2 与 `maxQueued=8` 当前为代码硬编码值，符合计划 H15 描述。
- 用户角色定义 7 个 md（architect、integrator、planner、quality-reviewer、spec-reviewer、tester、worker）+ 内置 3 个，总计 10 与 overrides 对齐。
- `settings.packages` 17 项，其中自维护包：`npm:@jackice/pi-approval-gate`、`npm:@jackice/pi-tool-ui`、`npm:@jackice/pi-subagents`（pi-ui 作为 tool-ui 依赖间接安装）。

## 2. 干净环境构建/测试/打包（H0-02）

两个独立目录，互不污染用户 Pi：

| 步骤 | 最低端（frozen lock → Pi 1.6.1） | 生产端（独立锁 → Pi 1.7.0） |
|---|---|---|
| 安装 | `git worktree add --detach /tmp/pisub-h0/min 0d836b7` + `bun install --frozen-lockfile` → pi 1.6.1 | 同 commit `git archive` 复制 + `package.json` devDependency 改 1.7.0 + `bun install` → pi 1.7.0 |
| typecheck | exit 0 | exit 0 |
| test | 187 tests / 187 pass / 0 fail / **0 skipped** / exit 0 | 同上 |
| build | exit 0；`index.js` 217.64 KB、`detached-runner.js` 56.12 KB | 同尺寸 |
| `npm pack --dry-run` | 33 files、package 117.6 kB、shasum `339ee3d865445e88ff36c5ec4a822919b6705168`、exit 0 | 33 files、117.6 kB、shasum `bc9116fd5457d88e6f02b68daf8bdadf9da3da01`、exit 0 |

证据：`evidence/h0/{min,prod}-typecheck.txt`、`-test.txt`、`-build.txt`、`-pack.txt`。

说明：
- 本机 `bun.lock` 锁 1.6.1，但仓库工作树的 `node_modules` 实际是 1.7.0（脏安装）；本文件两组数字分别来自干净安装，未用脏 install 的结果冒充最低端。
- pack 里仍含 7 份 Skill（`skills/` 共 9 个条目含 LICENSE/NOTICE），即 H17 现状；同时 `pi.skills` 字段存在（见 §5）。
- 0 skipped 说明 Gate 集成测试在本机实际执行（不依赖 skip 放行）。

## 3. 红测（H0-03，未修改实现）

`probes/h0/red-tests.mjs`（在 0.1.0 上运行，证据 `evidence/h0/red-tests.json`）：

| ID | 复现 | 当前结果 | 关闭任务 |
|---|---|---|---|
| H01 | 两个独立进程各写 50 条（RunStore 全量覆写） | 索引只剩 **50/100** 条，但磁盘上 100 个 attempt 文件都在 → 真实数据丢失 | H1-01 / T01 |
| H03 | 同一 runId 的 attempt-1（failed）后写 attempt-2（succeeded） | `store.list()` 只见 attempt-2；attempt-1 文件在盘上但无查询 API | H1-02 / H2-01 / T04 |
| H02 | `GlobalCapacity.release('run-1')` | 同时删除 slot-0（自己）与 slot-1（模拟新 attempt 的占用）→ 释放不绑定 token/attempt | H1-03 / T08 |
| H12 | `wrapText('😀😀😀', 3)`、`wrapLines(['任务委派'], 4)` | 切出孤立 surrogate（JSON 本身无法 UTF-8 编码）；CJK 按 UTF-16 而非列宽折行 | H4-02 / T31 |
| H17 | `npm pack --dry-run` | 打包 `skills/` 下 7 个 Skill + `pi.skills: ["./skills"]` | H3-03 / T40 |

未在 H0 复现（源码静态证据已足够，按计划留 H1/H2）：H04/H07/H08/H09/H10/H11/H13/H14/H15/H16/H18/H19/H20（后者为新增范围，H1/H2/H4 红测随实现）。

## 4. pi-ui 公共契约（H0-04）

- 安装源：pi-ui 0.9.3（生产同装包）；`npm pack` 出真实 tarball 后在**仅装 pi-ui 的干净消费者**（无 Pi、无 pi-tui）中运行 `probes/h0/ui-consumer-probe.mjs`：**7/7 通过**。
- 根导出齐全：`displayWidth/normalizeWidth/sanitizeText/sanitizeLine/wrap/truncate/pad/middleTruncate/fromPiTheme/plainTheme/ToolCard/StatusLine/Panel`。
- `ToolCard` 在 0/1/2/10/40/120 列下每行 `displayWidth<=width`，0 列返回空；CSI/OSC/DCS/bidi/CJK/emoji 注入全部被净化。
- 已发布 0.9.3 **已无 `peerDependencies`**（源码 commit `ed7166d` 仍有 optional pi-tui peer，但已发布包没有）→ H4 的"移除 optional peer"对生产无需改动，若从源码重发需先移除。
- ZWJ 事实：`sanitizeText('👨‍👩‍👧‍👦')` 输出宽度 8 且不等于输入（ZWJ 被剥离，家庭 emoji 退化为 4 个）→ 计划 §H4-02 的"不能承诺原始 ZWJ 不变化"准确，T31 需按该策略断言。
- 消费者陷阱：`StatusLine.props.meta` 是**字符串**（传数组抛 `TypeError: stripTerminalSequences(...).replace is not a function`）。H4-03 的 HUD 必须自行拼接 meta 字符串；该探针已固化为一条检查项。

## 5. 配套仓库现状（H0-05）

- pi-tool-ui（生产 1.2.6，仓库 `047f29e` 亦为 1.2.6，peer 已是 `*`）：`dist/integration/resolver.js` 的 `factories` 只有 edit/hashline/bash/write/read，`allowed` 映射同样没有 `task`；对未列名工具**原样返回 `next()` 的结果对象**（不是副本）。→ 引入 `task` 与保留历史 `subagent` **均无需改 pi-tool-ui**，计划 §7.6 的"若已满足则不改逻辑"分支成立；"exact SDK peer"问题在 1.2.6 已不存在。
- pi-approval-gate 0.2.0：`index.ts:69-72` 用 `createBashToolDefinition` + `registerTool` 替换 bash，`:177-179` 为 shadow 时的 `tool_call` block，`:161/264` 为 `sameSourceFile`；`src/dialog.ts:18` 含 `process.env.PI_SUBAGENT_CHILD === "1"`（另有 README/CHANGELOG/tests 引用）。
- 7 份 Skill 的 user/package 对照（sha256 前 12 位）：brainstorming、receiving-code-review、systematic-debugging、test-driven-development、verification-before-completion、writing-plans **完全相同**；`subagent-driven-development` 用户版 7369 B（`8c62414f1370`）≠ 包内版 1697 B（`ac6654bc66dd`，为 stub）。→ 冲突真实存在，且真正有内容差异的只有 SDD。
- 用户 SDD Skill 的实际契约（`~/.pi/agent/skills/subagent-driven-development/references/execution.md` + `workflows/task.js`）：
  - 明确以 **Pi 1.6.0 / pi-subagents 0.90.0** 为基线；
  - 使用 `subagent({action:"validate", workflow})`、`async:true`、`args`、`runs.run` / `runs.all`、`reuseFrom`；
  - 0.1.0 的九项 action 里**没有** `validate`/`workflow`/`async`/`args`/`reuseFrom` → 用户当前 SDD 流程在该版本上不可直接运行，必须按 §H3-02a B 迁移（task + `/subagents sdd init/bind/reuse`），否则 T47/T73 不能关闭。该结论与计划 P5-04 的"未完成"一致。

## 6. 兼容与契约短探针（H0-06 / H0-07）

`probes/h0/` 六个探针在 **Pi 1.6.1 与 1.7.0 上都通过**（证据 `evidence/h0/{min,prod}-*-probe.json`）：

| 探针 | 覆盖 | 关键结论 |
|---|---|---|
| `host-contract-probe.mjs` | ③ tool_call 守卫、B anchor、C 工具集合、D 统计接口 | `DefaultResourceLoader({extensionFactories, noExtensions})` 注入的 inline 守卫**确实阻断真实 dispatch**：bash `tool_execution_end isError=true`、canary 文件未创建、结果文本携带 `H0_GUARD_BLOCKED:bash`；`getAllTools()` source 为 `builtin:read` / `<inline:h0-inline>`；active==callable==allowlist；`subscribe()` 返回函数；`getContextUsage()` 返回 `{tokens:0, contextWindow:128000, percent:0}` |
| 同上（anchor 部分） | H1-02 幂等身份 | tool execute 时 `getBranch()` 里**恰好一条** assistant entry 的 `content[].toolCall.id` 等于当前 toolCallId，且该 entry 就是当下 leaf（`parentId` 可用）→ "逆序找最近持久化 assistant entry + name/id 精确匹配"可行；也证明必须用 `parentId` 而非 `leafId` |
| `host-renderer-probe.mjs` | ① self 渲染管线 | call→result 在同一 `selfRenderContainer` 内组合；call 组件在 `render()` 时读共享 state 才能实现"单卡片"（预先算行会重复渲染 call）；`renderResult` **每次 update 只调用一次**，`lastComponent` 只在后续流式更新时有值；self 模式自带一个前导空行 |
| 同上（outputPad，**反证**） | R04 | `selfRenderContainer` 是普通 `Container`（1.6.1/1.7.0 均 `new Container()`），宿主只在 `instanceof Box` 时 `setPaddingX(outputPad)` → **self 模式不会替扩展加 padding，且 renderer 收到的是 outer width**：实测 `outputPad=2` 时左 padding=0、`render(width=40)` 收到 40；对照 `renderShell:'default'` 时宿主左 padding=2。未包装的输出会直接超出宽度（host 不做裁剪）。**结论：v1.4 §7.5 第 2 步与 §10.4 R04 的"直接使用 width、不再减 outputPad"是错的，应恢复为"扩展必须自行应用 outputPad"** |
| `gate-headless-probe.mjs` | ④ Gate | 危险命令 `rm -rf <canary>` 在 6 ms 内 denied 且 canary 存活；`always-ask` + print 模式 2 ms 内 denied、不排队不挂起；`getAllTools()` 中 bash 来源=gate 的 `index.ts`（辅助证据）；两个扩展同时注册 `bash` 时 Pi 在加载期报 `Tool "bash" conflicts with ...`（fail closed），伪 bash 未执行 |
| `task-contract-probe.mjs` | H0-07 schema/onUpdate/旧 action | flat schema（含 `tasks` 1..4、`additionalProperties:false`）被宿主接受；参数完整到达（goal/mode/2 成员/name）；`tool_execution_update` 收到 2 次 partial；`action:"parallel"` 在 **execute 之前**被 schema 校验拒绝（`expected one of [...]`）；`executionMode:'sequential'` 可设置 |
| `abort-probe.mjs` | H0-07 Esc/abort | `session.abort()` 触发工具 `signal.aborted`，等待型工具返回 `wait_cancelled`，`prompt()` 未 reject → 前台 Esc 取消本批的接缝成立 |
| `fs-primitives-probe.mjs` | ⑤ FS | `linkSync` 独占创建第二次得 `EEXIST`；temp→fsync→rename→目录 fsync 通过；rename 覆盖原子替换；APFS 上 `/dev/null` fsync 不报错（异常分支需按 EINVAL/ENOTSUP 单测覆盖） |

新增需要记录的语义细节（进入 H2/H4 实现约束）：
1. **被守卫阻断的工具调用仍会发出 `tool_execution_start`**（`host-contract` 观测到 start+end(isError)）→ §7.7 的 `toolCalls` 不能"每次 start 计一次"就当作真实模型工具执行数，必须区分 blocked/denied。
2. `getContextUsage()` 在空会话返回 `tokens:0`（不是 `null`/`undefined`）→ unknown 判定不能只看 falsy，需结合会话阶段。
3. `lastComponent` 对 result slot 基本不可用（result 渲染不重跑）→ 卡片复用只能靠"同一个组件实例 + `setProps`"，不能依赖 `lastComponent`。

## 7. 待用户/后续阶段

| 项 | 状态 | 说明 |
|---|---|---|
| 真实 Ghostty/tmux 执行前/中/后 PTY 原始证据 | pending | 需要用户在场截图或提供原始 PTY transcript；H0 未用截图推断运行状态 |
| 用户 SDD Skill 迁移 diff 草案 | pending | 已静态清点契约（§5），迁移 patch 需在 H3-02a/H3-03 产出并经用户确认 |
| SDD 独立工作树授权方式确认 | pending | 计划 §H3-02a 的 `init --worktree` 用户确认路线需用户点选；H0 未擅自假设 |
| 真实付费模型验收 | 未执行 | 计划默认禁止，未授权 |
| 生产替换 | 未执行 | H0 不修改生产配置与安装 |

## 8. 进入 H1 的前置结论

- H0 门禁所需能力（renderer/widget/tool_call 守卫/Gate/FS/扩展点）在最低端与生产端**均实测可用**；无 BLOCKED 项。
- 唯一需要先改计划文本的是 **R04/outputPad 归属**（本文件 §6 反证）；改完即可按 H1-01 → H1-03 → H1-03a 顺序开工。
- CI 与 macOS 实机矩阵（T38/T64）需在 H5 前补 Node setup 与 macOS job；当前 CI 无 Node 版本固定，不能用它证明 Node>=22。
