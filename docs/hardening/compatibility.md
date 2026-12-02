# 兼容矩阵（H0-06 快照）

未修改任何 Pi 源码、发布物或用户配置。所有条目均为本机实测或固定 commit 静态核对；
测试版本与 peer 范围分开记录，禁止把精确测试值写进 peer。

## 1. Pi 宿主

| 项 | 值 |
|---|---|
| 生产安装 | `@earendil-works/pi-coding-agent` 1.7.0（`~/.bun/install/global/node_modules`） |
| 最低端测试 | 1.6.1（bun cache，`bun install --frozen-lockfile` 可离线复现） |
| 声明范围 | Subagents peer `>=1.6.1 <2`（未改） |
| 已实测接口 | `renderShell`、`ToolRenderContext.state/lastComponent/argsComplete/outputPad`、`ToolDefinition.executionMode`、`setWidget(factory,{placement})`、`DefaultResourceLoader.extensionFactories/noExtensions/additionalExtensionPaths`、`AgentSession.{subscribe,getActiveToolNames,getCallableToolNames,getAllTools,getContextUsage}`、`ctx.sessionManager.{getBranch,getLeafId,getSessionId}`、`ctx.ui.custom` overlay 与 `TUI.terminal.{columns,rows}` |
| 两版一致性 | 上述接口在 1.6.1 与 1.7.0 的 `dist/**/*.d.ts` 中同名同形；六个探针在两版上全部通过 |
| 不依赖 | 不改 Pi、不 fork、不 patch、不装第二份 SDK；不支持 `pi-tui` 直接 import |

### 1.1 必须修正的计划断言（有反证）

**self-render 的 `outputPad` 由扩展负责，不是宿主负责。**

- 源码：`dist/modes/interactive/components/tool-execution.js`
  - `selfRenderContainer = new Container()`（1.6.1 与 1.7.0 同为普通 `Container`，不是 `Box`）
  - `updateDisplay()` 只对 `renderContainer instanceof Box` 执行 `setBgFn`/`setPaddingX(this.outputPad)`
  - `render(width)` 把同一个 outer `width` 交给 `selfRenderContainer`
- 实测（`evidence/h0/*-host-renderer-probe.json`）：`outputPad=2` → 卡片左 padding = **0**，`render()` 收到 `width=40`（outer）；`renderShell:"default"` 对照左 padding = 2。
- 结论：`renderShell:"self"` 的扩展必须自己应用 `context.outputPad`（并自行 wrap 到 `width`，宿主不裁剪）。计划 v1.4 §7.5 第 2 步、§10.4 R04 需按此反证回改；T60/T72 的断言保持不变（"外侧 pad 只出现一次、可见外列等于 inner width"），但实现责任方是扩展。

## 2. pi-ui

| 项 | 值 |
|---|---|
| 生产安装 / 测试 tarball | 0.9.3（`npm pack` 出的 `jackice-pi-ui-0.9.3.tgz`，在无 Pi/无 pi-tui 的干净消费者中验证） |
| peerDependencies | 已发布 0.9.3 **无 peer**；源码 `ed7166d` 仍有 optional `@earendil-works/pi-tui ^1.6.0`（仅当从源码重发时才需要移除） |
| runtime dependencies | `get-east-asian-width@1.6.0`（干净消费者可离线安装） |
| 已验证导出 | `displayWidth/normalizeWidth/sanitizeText/sanitizeLine/wrap/truncate/pad/middleTruncate/fromPiTheme/plainTheme/ToolCard/StatusLine/Panel` |
| ToolCard 契约 | `new ToolCard(theme,{title,status,meta?,sections?,frame?,showHeader?})`、`setProps/setTheme/invalidate/render(width)`；`ToolStatus = pending\|streaming\|running\|success\|error\|unknown`（无 cancelling）；sections 只 truncate 不 wrap |
| 宽度 | 0/1/2/10/40/120 列每行 `displayWidth<=width`；0 列返回 `[]` |
| 注入与 Unicode | CSI/OSC/DCS/bidi/CJK/emoji 净化通过；ZWJ 被剥离（家庭 emoji → 4 个），与计划 §H4-02 的声明一致 |
| 消费者陷阱 | `StatusLine.props.meta` 是字符串；传数组抛 `TypeError`。HUD 需自行拼接 |
| 版本策略 | 消费方按 `^0.9.3` 引入（仅在最低端与生产端 pack 实测通过后冻结） |

## 3. pi-tool-ui

| 项 | 值 |
|---|---|
| 生产安装 / 仓库 | 1.2.6；仓库 `047f29e` 的 `package.json` 亦为 1.2.6 |
| peer | `@earendil-works/pi-coding-agent: "*"`、`@earendil-works/pi-tui: "*"`（**已非 exact**，无需本轮修改） |
| resolver 行为 | `factories` 仅 edit/hashline/bash/write/read；未列名工具直接 `return original`（同一对象）→ `task` 与历史 `subagent` 天然 passthrough |
| 本轮结论 | **no change**（不加业务 renderer、不改 peer）；T60 仍需在两个扩展加载顺序下断言 identity |

## 4. pi-approval-gate

| 项 | 值 |
|---|---|
| 生产安装 / commit | 0.2.0 / `50714b7` |
| bash 注册方式 | `index.ts:69-72` `createBashToolDefinition` + `pi.registerTool`（**确实替换 bash，不只是 hook**）；`:177-179` shadow 时 `tool_call` block；`:161/264` `sameSourceFile` |
| headless 行为 | print 模式：危险命令 6 ms 内 deny 且无副作用；`always-ask` 2 ms 内 deny、不排队、不挂起 |
| 冲突行为 | 两个扩展同名注册 bash → Pi 加载期报 `Tool "bash" conflicts with ...`（fail closed），伪 bash 未执行 |
| 遗留项 | `src/dialog.ts:18` 仍以 `PI_SUBAGENT_CHILD==="1"` 判 child（README/CHANGELOG/tests 同步引用）；按 H2-03 改为 mode/hasUI 判据并迁移测试 |
| 本轮结论 | 需要最小改造（删除全局 env 判据 + prompt 分支前置 mode 检查）；其余行为已经满足 |

## 5. 文件系统与运行前提（H1-03 / H1-01）

| 能力 | 本机实测 |
|---|---|
| `linkSync` 硬链接独占创建 | 第二次创建 `EEXIST`（可作为跨进程锁原语） |
| temp → fsync → rename → 目录 fsync | 通过；rename 覆盖为原子替换 |
| `O_NOFOLLOW` / `O_DIRECTORY` | 可用 |
| 不支持的 FS 处理 | 需在实现中把 `ENOTSUP/EOPNOTSUPP/EXDEV` 归为 `UNSUPPORTED_AGENT_DIR`；本机 APFS 未触发，测试需用 fake 错误注入覆盖 |

## 6. 测试入口与 skip 规则（当前事实）

| 项 | 值 |
|---|---|
| test script | `PI_SUBAGENTS_TEST_HOOKS=1 node --test tests/unit/*.test.ts tests/integration/*.test.ts` |
| 本机结果 | 187 tests / 187 pass / 0 skipped（最低端与生产端均如此） |
| Gate 集成测试 | 依赖 `~/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts`；本机存在故未 skip。计划要求新增 `PI_SUBAGENTS_TEST_GATE_ENTRY` 以便 mandatory 时显式失败而非 skip |
| PTY 测试 | `tests/integration/pty-ui.test.ts` 仅 darwin，且只校验 HUD ANSI 标记，不等价于真实 Pi TUI |
| CI | `ubuntu-latest` + bun，仅 `bun install/typecheck/test/build/pack`；无 Node setup、无 macOS job |

## 7. 明确不支持 / 不在本轮

- Windows。
- 无硬链接或 `rename` 原子性不可用的 agentDir（fail closed，不退回无锁）。
- 同 UID 任意进程主动篡改（威胁模型不扩大）。
- Pi 内部私有 API、`fork`、`patch-package`、替换 Pi 模块。
- workflow script 解释器（旧 `action:"validate"/workflow` 由 H3 迁移，不实现）。
