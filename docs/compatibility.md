# 兼容性与环境基线（P0-01）

- 采集日期：2026-11-27
- 采集主机：Darwin 25.6.0 / arm64
- 文档状态：**P0-01 closeout 证据汇总**。A/B/C/D 隔离配置与版本/SHA 见 `docs/evidence/p0-a/2026-12-01-p0-a-closeout.md`；Gate/多栏属于 P0-05/P0-06。
- 证据分类：S = v1.3 固定的上游源码快照；L = 本机静态读取；R = 本机实际命令执行。

## 1. 运行时

| 项 | 实际值 | 来源 |
|---|---|---|
| OS | Darwin 25.6.0 arm64 | R: `uname -ms` |
| Node | v25.9.0 | R: `node -v` |
| Bun | 1.3.14 | R: `bun -v` |
| pnpm | `pnpm`/`pnx` 存在于 `~/.bun/bin` | L |
| 用户 Pi agentDir | `/Users/jackice/.pi/agent` → realpath `/Users/jackice/dev/src/github.com/jackice/dotfiles/pi/.pi/agent` | R: `realpath` |

## 2. Pi 安装（默认 PATH 漂移，基线改为显式固定）

| 安装 | 版本 | 入口 | 说明 |
|---|---|---|---|
| `/tmp/pi160` | **1.6.0** | `/tmp/pi160/node_modules/.bin/pi` | 默认 `which pi` 仍解析到这里 |
| Bun global | **1.7.0** | `/Users/jackice/.bun/bin/pi` | 已漂移；不再作为基线 |
| 仓库 pinned | **1.6.1** | `<repo>/.baseline/pi161/node_modules/.bin/pi` | `./scripts/install-pi-baseline.sh` 生成；v1.3 基线 |

哈希与包元数据：

| 文件 | SHA256 |
|---|---|
| `/tmp/pi160/.../@earendil-works/pi-coding-agent/package.json` | `ea92c5541390fa391ed7157f153a44e931b4aef52f811ebf25cfb0bbafcdb9bb` |
| `~/.bun/install/global/.../@earendil-works/pi-coding-agent/package.json` | `1b53052f582c9ce50fa7cc4869c1cd96efb6dcd3e311b8af43f49da54003a191` |
| 两个安装的 `dist/bundle/cli.js` | `e79626f2dd6f94aa45d30f3fa63cd84319a6eefcd150b353cfaf274366926774`（相同） |
| 1.6.1 `dist/index.d.ts` | `b896b72effa2ee729087181a294cf93c45abc323daad2aadbda5f449acafa54a` |

1.6.1 SDK 包版本（`~/.bun/install/global/node_modules/@earendil-works/`）：`pi-agent-core`、`pi-ai`、`pi-codemode`、`pi-coding-agent`、`pi-mcp`、`pi-schema`、`pi-telemetry`、`pi-tui` 均为 1.6.1；另有 `chord` 1.1.0、`pi-client` 0.85.0、`pi-protocol` 0.85.0。

**风险登记**：v1.3 基线为 Pi 1.6.1；默认 PATH 是 1.6.0，Bun global 已漂移到 1.7.0。已新增 pinned 1.6.1 与 `PI_BIN` 探针支持，见 `docs/evidence/p0-a/2026-11-28-pi-1.6.1-pinned.md`。该固定关闭了 executable 漂移，但 1.6.1 下 A/C/D、真实付费和 Gate/PTY 组合仍未全验。

## 3. 历史基线：`pi-subagents@0.90.0`（2026-11-28 已移除）

| 项 | 值 |
|---|---|
| 安装路径 | `/Users/jackice/.pi/agent/npm/node_modules/pi-subagents` |
| realpath | `/Users/jackice/dev/src/github.com/jackice/dotfiles/pi/.pi/agent/npm/node_modules/pi-subagents` |
| 版本 | 0.90.0 |
| license | MIT（Copyright (c) 2026 Nico Bailon） |
| repository | `git+https://github.com/nicobailon/pi-subagents.git` |
| registry `gitHead` | `f8248a7d0851df3dec8313764bd0be89d261003d` |
| registry integrity | `sha512-C8fc4uXluFCiE9GhTlepSeYPOCZ44v4DfUMa8KTy7DS/6YKGay+ap96d7BzenlkUlM17dnlLUtbB5DlDJOMJ5Q==` |
| tarball | `https://registry.npmjs.org/pi-subagents/-/pi-subagents-0.90.0.tgz` |
| `last-seen-version.json` | `{"version":"0.90.0"}` |
| peerDependencies | `@earendil-works/pi-agent-core` `*`、`pi-ai` `>=1.2.0`、`pi-coding-agent` `*`、`pi-tui` `*`、`typebox` `*` |
| dependencies | `@js-temporal/polyfill` 0.5.1、`acorn` 8.18.0、`jiti` 2.7.0、`undici` 8.12.4、`yaml` 2.8.3 |

关键文件 SHA256：

| 文件 | SHA256 |
|---|---|
| `package.json` | `7f9d3bc7d80a8d93a66ed871b3b55dcd59c0d0b707418a18853bb38771168f56` |
| `index.js` | `ce413b7cb2e174f76d21a29a95704dcdfdbcb3c95049833dd4009d233e5f1b01` |
| `index.d.ts` | `0bb6946cacf8169986e660aa618ee8c1d8309c0b5e024f4e40e096d35b9848a2` |
| `LICENSE` | `2d20dfacd9742706e564470dc77438608a1e54b0ed46959f080709389209093c` |
| `docs/agents.md` | `ab079fdac5e1c0c5f467592b6cee4df44e7ff27fd354e086bd90b4b34434f269` |
| `docs/workflows.md` | `c873bd8285204307cbc967ffbe0485e6350dec99b0b8d4a192c60ba256cb0c3d` |
| `docs/configuration.md` | `8cb01ecd6cc2bbffc113aa6ece3c09b43e88938cb47f9741778ff975da433627` |
| `agents/reviewer.md` | `6cc1e874eebfb97d2273d9432aa84e8ecf10295d6002853c3a404e4c8959fd63` |
| `agents/evidence-auditor.md` | `a57db5a6132ee006444b8baa6a06cbb4b0e2613a89f98550213fe4ae5c4a7c5c` |
| `agents/oracle.md` | `3cd267c91f73e47f107d93d3fada29969b0140041d62a41f997b0854a126e09c` |

包规模：`src/` 7.6 MiB、`bundle/` 4.1 MiB（`du -sh`）。源码与 bundle 同时发布；本机没有上游 Git checkout，registry `gitHead` 是唯一 commit 线索，标记为 **registry 元数据，未在本地核验**。

### 3.1 实际根导出与子路径

实际 loader 入口是 `bundle/index.js`（`package.json` 的 `exports["."]` 与 `pi.extensions` 指向它）；根 `index.js` 只是版本检查/加载 shim。`index.d.ts` 只声明默认导出 `registerSubagentExtension(pi)`。

`package.json.exports` 实际子路径：

```text
.  ./background-work  ./external-job-provider  ./external-runs  ./agents
./inspectors  ./delegation  ./capability-ceiling  ./workflow-resources
./required-child-extensions  ./preflight  ./control-channel  ./intercom-bridge
./child-tool-plan  ./shared-types  ./project-panes
```

公开 API 的 `.d.ts` 导出覆盖：agent 运行时注册、background-work registry、capability ceiling、child tool plan、async stop、delegation 事件协议、external job/run provider、inspector 注册、intercom bridge、launch preflight、project panes、required child extensions、shared DTO、workflow resource 注册。完整签名以安装包 `.d.ts` 为准，本文件不复制全部类型。

## 4. 生态包实际版本（与计划基线差异）

| 包 | 实际 | v1.3 计划基线 | 影响 |
|---|---|---|---|
| `@jackice/pi-ui` | 顶层 0.5.0；pi-tool-ui 嵌套 0.9.0 | 0.5.1（§1.1 固定源码） | **用户选定最新 0.9.0 为基线**；需重开 G4-UI/§7 快照核对 |
| `@jackice/pi-session-todo` | 0.1.2 | §1.1 写 0.1.1，§1.3 报告 0.1.2 | 以 0.1.2 为准，记录版本漂移 |
| `@jackice/pi-approval-gate` | **0.2.0** | 0.1.6 | **0.2.0 已是 npm latest**；必须重开 G0-Bash/G4-Bash，并验证与 Pi 1.6.1 的兼容性 |
| `@jackice/pi-tool-ui` | 1.2.3 | 未固定（L 基线） | peer 精确要求 `pi-coding-agent: 1.6.0`；与选定 1.6.1 存在 peer 冲突，需 P0-06/P4-04 实测 |
| `@jackice/hashline` | 0.1.2 | 0.1.2 | 一致 |
| `@jackice/pi-prompt` | 0.2.1 | 未固定 | 记录 |
| `@jackice/pi-memory-rust` | 0.1.19 | 未固定 | 记录 |
| `surf-cli` | 2.26.0 | 未固定 | 提供 web 工具来源，P0-A 迁移需确认 |

所有包 license 均为 MIT（`package.json` 读取）。

### 4.1 pi-ui 导出快照（选定 0.9.0）

子路径（0.9.0）：`. /diff /views/edit /views/todo /views/approval /core/theme /views/bash /views/write /views/read`。

根导出：`displayWidth, middleTruncate, normalizeWidth, pad, sanitizeLine, sanitizeText, truncate, wrap`；`fromPiTheme, plainTheme, TONE_TO_TOKEN`；`BORDERS, fitLine, joinSides, renderChildLines, rule`；`Panel`（含 frame 类型）、`ToolCard`、`CodeBlock`、`OutputBlock`、`StatusLine`、`SegmentBar`、`InlineGauge`、`CodeFrame`、`TreeList`；`adaptHashlineDetails` 与 diff 类型；`EditView`、`BashView`、`WriteView`、`ReadView`、`TodoView`、`ApprovalView`。

结论：0.9.0 已提供 v1.3 §7.1 所指的 **ToolCard / OutputBlock**，以及本仓需要的 `BashView`、`WriteView`、`ReadView`、`EditView`。Subagents 卡片应基于 0.9.0 组合，但必须做 pack 与真实 TUI 渲染验证；`pi-tool-ui@1.2.3` 的 peer 是 `pi-coding-agent: 1.6.0`，与选定 1.6.1 的冲突在 P0-06 关闭前不得标记通过。

已装顶层 `@jackice/pi-ui` 仍为 0.5.0；0.9.0 仅在 pi-tool-ui 的嵌套依赖中。P0-06 必须明确采用 0.9.0 的解析路径，不能混用两套版本。

## 5. 本机实际配置与资源

| 项 | 值 |
|---|---|
| `settings.json` SHA256 | `1dce064d5b0a63fb128502ba89d4c8069c5a524b48198359391c93f704ce26e3` |
| dotfiles HEAD | `fa6604e6`（分支 `feat/refactor-pi`） |
| 用户 agents | 7 个文件，哈希见 `migration-report.md` |
| `agentOverrides` | 10 个角色（见 `migration-effective.json`） |
| `packages` | 14 个 package 条目，含 `npm:pi-subagents` 与 `npm:@jackice/pi-tool-ui@1.2.3` |
| `approvalGate` | `{"guard":"uv"}` |
| `toolUi` | 启用 edit/hashline/bash/write/read，layout 均为 `omp` |

## 6. 已执行测试与命令

| 命令 | 结果 | 证据 |
|---|---|---|
| `node --test ~/.pi/agent/skills/subagent-driven-development/tests/workflow.test.mjs` | **14 pass / 0 fail**，37.66ms | `docs/evidence/p0-a/sdd-workflow-test-2026-11-27.txt` |
| `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover ...` | **10 tests OK**，1.65s | `docs/evidence/p0-a/sdd-helper-unittest-2026-11-27.txt` |
| `node ~/.pi/agent/skills/subagent-driven-development/scripts/check-config.mjs` | `scope: consistent`；10 个角色；提示受信项目 scope 可整体替换用户 scope | `docs/evidence/p0-a/sdd-check-config-2026-11-27.txt` |
| `node probes/p0-b/sdk-baseline.mjs`（Pi 1.6.1） | **PASS**：createAgentSession、隔离 loader、精确工具、原生 read、usage | `docs/evidence/p0-b/sdk-baseline-2026-11-28.txt` |
| `node probes/p0-b/control-and-isolation.mjs`（Pi 1.6.1） | **PASS**：ambient 隔离/对照、pre-dispatch write block、reopen 不重放、steer、双会话并发 | `docs/evidence/p0-b/control-and-isolation-2026-11-28.txt` |
| `node probes/p0-b/registered-tool-whitelist.mjs`（Pi 1.6.1） | **PASS**：扩展/自定义工具不可 call；直接调用返回 not found；零副作用 | `docs/evidence/p0-b/registered-tool-whitelist-2026-11-28.txt` |
| `node probes/p0-b/abort-and-dispose.mjs`（Pi 1.6.1） | abort signal 到达；执行中工具仍完成并产生副作用；慢流 abort 等待约 5s | `docs/evidence/p0-b/abort-and-dispose-2026-11-28.txt` |
| `node probes/p0-b/compaction.mjs`（Pi 1.6.1） | **PASS**：手动 compaction 生成 summary，tokensBefore 35313 → estimated 22068 | `docs/evidence/p0-b/compaction-2026-11-28.txt` |
| `node probes/p0-c/compare.mjs`（Pi 1.6.1） | **PASS**：foreground / detached / packed 结果与 usage 一致；pack 文件齐全；auth `{}` | `docs/evidence/p0-c/foreground-detached-pack-2026-11-28.txt` |
| `node probes/p0-d/claim-ipc.mjs` | **PASS**：claim EEXIST、PID+start stale、UDS framing/reconnect/oversize close | `docs/evidence/p0-d/claim-ipc-2026-11-28.txt` |
| `node probes/p0-d/kill-scenarios.mjs` | **PASS**：父 SIGKILL 后 runner 完成；runner SIGKILL 无结果；重复 claim exit 3 | `docs/evidence/p0-d/kill-scenarios-2026-11-28.txt` |
| `node probes/p0-gate/headless.mjs`（Pi 1.6.1） | **PASS**：Gate 0.2.0 显式加载；strict 下 printf 执行、rm -rf deny、pip 被 uv guard 阻断；无挂起 | `docs/evidence/p0-gate/gate-headless-2026-11-28.txt` |
| Gate 0.2.0 + Pi 1.6.1 headless | **PASS**：独立 1.6.1 + npm Gate 0.2.0；safe/deny/uv 全部通过；R2/R3 仍开 | `docs/evidence/p0-gate/2026-11-28-gate161-headless.md` |
| Gate 0.2.0 + Pi 1.6.1 user_bash | **PASS**：`!rm -rf` 弹 HIGH 审批，Esc deny，canary 存活 | `docs/evidence/p0-gate/2026-11-28-gate161-user-bash.md` |
| Gate 0.2.0 + Pi 1.6.1 user_bash allow/arm | **PASS**：Allow once 删除 canary；arm 窗口拒绝 | `docs/evidence/p0-gate/2026-11-28-gate161-user-bash-allow-arm.md` |
| 1.6.1 in-flight Bash cancel | **PASS**：`sleep 300` 取消后 canary 不存在、无残留进程 | `docs/evidence/p0-gate/2026-11-28-real-bash-cancel-cleanup.md` |
| `python3 probes/p0-pty/pty_probe.py <w> <h>`（Pi 1.6.1） | 20/30/40/120/240 通过 HUD/update/F2/Esc/quit；10/2 未进入 UI | `docs/evidence/p0-pty/pty-*-2026-11-28.txt` |
| `python3 probes/p0-pty/subagent_pty_probe.py 120 40`（Pi 1.6.1） | **PASS**：真实子会话事件驱动 HUD；运行中/完成后 Inspector；Esc 关闭；shutdown | `docs/evidence/p0-pty/subagent-*-2026-11-28.txt` |
| `python3 probes/p0-pty/control_pty_probe.py <mode>`（Pi 1.6.1） | **PASS**：steer 投递、stop 取消、前台 Esc 取消、Inspector Esc 优先关闭 | `docs/evidence/p0-pty/control-*-2026-11-28.txt` |
| `node --test tests/unit/control.test.ts` | **10/10 pass**：cancel/steer/complete、幂等、冲突、stale、abort unknown、subscriber 隔离 | `tests/unit/control.test.ts` |
| `node --test tests/unit/journal.test.ts` | **4/4 pass**：原子 snapshot、append receipts、坏 JSON、0700/0600、symlink 拒绝 | `tests/unit/journal.test.ts` |
| `node --test tests/integration/durable-uds.test.ts` | **PASS**：跨进程 UDS steer/cancel、journal restore、重复 cancel 幂等 | `docs/evidence/p0-runtime/runtime-tests-2026-11-28.txt` |
| `node --test tests/unit/lease.test.ts` | **5/5 pass**：lease 精确匹配、stale/held/release、renew、expiry、takeover、symlink | `tests/unit/lease.test.ts` |
| `node --test tests/integration/real-runner-lease.test.ts` | **3/3 pass**：真实 runner、renewal/takeover、断线后 takeover | `docs/evidence/p0-runtime/peer-auth-takeover-tests-2026-11-28.txt` |
| `node --test tests/unit/uds-auth.test.ts` | **PASS**：socket 0600、owner UID、宽权限客户端拒绝 | `docs/evidence/p0-runtime/peer-auth-takeover-tests-2026-11-28.txt` |
| `node --test tests/integration/event-stream.test.ts` | **PASS**：watermark 重连、missed replay、history gap→snapshot | `docs/evidence/p0-runtime/live-reconnect-tests-2026-11-28.txt` |
| `node --test tests/unit/event-journal.test.ts` | **3/3 pass**：持久 JSONL、增量 replay、trim、坏行 | `docs/evidence/p0-runtime/event-persistence-launch-gap-tests-2026-11-28.txt` |
| `node --test tests/unit/launch.test.ts` | **3/3 pass**：intent unknown、single claim、ready/interrupted/PID mismatch | `docs/evidence/p0-runtime/event-persistence-launch-gap-tests-2026-11-28.txt` |
| `node --test tests/integration/launch-gap-event-journal.test.ts` | **PASS**：launch intent→ready→interrupted；重复 spawn exit 3；events 持久 | `docs/evidence/p0-runtime/event-persistence-launch-gap-tests-2026-11-28.txt` |
| `node --test tests/unit/doctor.test.ts` | **3/3 pass**：pending/claimed/ready/terminal/interrupted/PID reuse/cleaned | `docs/evidence/p0-runtime/launch-doctor-tests-2026-11-28.txt` |
| `node --test tests/unit/command-journal.test.ts` | **3/3 pass**：last-state replay、0600、坏行、reconciliation | `docs/evidence/p0-runtime/command-reconcile-tests-2026-11-28.txt` |
| `node --test tests/integration/real-runner-lease.test.ts` | **6/6 pass**：renewal/takeover、断线、重试、命令跨重启去重、accepted unknown/abandon | `docs/evidence/p0-runtime/command-reconcile-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/control_pty_probe.py reconcile 120 40` | **PTY pass**：F11 确认、落盘、runner 返回 `COMMAND_ABANDONED` | `docs/evidence/p0-pty/2026-11-28-pty-reconcile.md` |
| `node --test tests/unit/reconcile-command.test.ts` | **8/8 pass**：参数解析、journal 发现/歧义/符号链接、候选列表、确认/取消/无 UI | `docs/evidence/p0-runtime/product-reconcile-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/product_reconcile_probe.py 120 40` | **PTY pass**：真实产品 `/subagents reconcile`、确认框、落盘 | `docs/evidence/p0-pty/2026-11-28-product-reconcile.md` |
| `python3 probes/p0-pty/product_reconcile_probe.py 120 40 list` | **PTY pass**：候选选择器、确认、落盘 | `docs/evidence/p0-pty/2026-11-28-product-reconcile-list.json` |
| `node --test tests/unit/doctor-command.test.ts` | **4/4 pass**：参数、发现、pending 报告、只读产品命令 | `docs/evidence/p0-runtime/product-doctor-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/product_doctor_probe.py 120 40` | **PTY pass**：真实产品 `/subagents doctor`、pending 报告 | `docs/evidence/p0-pty/2026-11-28-product-doctor.md` |
| `node --test tests/unit/cleanup-command.test.ts` | **3/3 pass**：参数、pending cleanup、lease 释放、确认/取消/无 UI | `docs/evidence/p0-runtime/product-cleanup-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/product_cleanup_probe.py 120 40` | **PTY pass**：真实产品 `/subagents cleanup`、确认、lease 释放 | `docs/evidence/p0-pty/2026-11-28-product-cleanup.md` |
| `node --test tests/unit/status-command.test.ts` | **4/4 pass**：参数、pending/cleaned、corrupt、只读表格 | `docs/evidence/p0-runtime/product-status-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/product_doctor_probe.py 120 40 status` | **PTY pass**：真实产品 `/subagents status`、运行列表 | `docs/evidence/p0-pty/2026-11-28-product-status.md` |
| `node --test tests/unit/inspect-command.test.ts` | **4/4 pass**：参数、result 脱敏、runId 查找、只读报告 | `docs/evidence/p0-runtime/product-inspect-tests-2026-11-28.txt` |
| `python3 probes/p0-pty/product_doctor_probe.py 120 40 inspect` | **PTY pass**：真实产品 `/subagents inspect`、脱敏事件 | `docs/evidence/p0-pty/2026-11-28-product-inspect.md` |
| `bun run build && npm pack` | **PASS**：11 modules，tarball 3 文件、11.9 KB | `docs/evidence/p0-pack/2026-11-28-product-pack.txt` |
| 解包目录 + `pi install` + PTY | **PASS**：干净 agent 加载 `/subagents`，退出 0 | `docs/evidence/p0-pack/2026-11-28-product-pack-install.md` |
| 生产 agent 移除 0.90.0 + 安装 0.0.0-p0.1 + PTY | **PASS（用户授权提前替换）**：`/subagents` 可用；核心 runtime 可用，detached/resume/UI 未完成 | `docs/evidence/p0-pack/2026-11-28-production-switch.md` |
| `node --test tests/unit/agent-definitions.test.ts` | **4/4 pass**：旧 frontmatter、覆盖、重复、symlink | `docs/evidence/p0-runtime/runtime-core-tests-2026-11-28.txt` |
| `node --test tests/unit/subagent-service.test.ts` | **6/6 pass**：队列、并发、取消、steer、中断恢复 | 同上 |
| `node --test tests/unit/subagent-tool.test.ts` | **3/3 pass**：list/run/status/wait | 同上 |
| `node --test tests/integration/sdk-backend.test.ts` | **1/1 pass**：真实 SDK faux child + read | 同上 |
| `node --test tests/integration/sdk-backend-gate.test.ts` | **1/1 pass**：真实 approval gate + bash | 同上 |
| 全量 `node --test` | **83/83 pass** | `docs/evidence/p0-runtime/runtime-core-tests-2026-11-28.txt` |
| 真实 agent `/subagents list` | **PASS**：`subagent tool: active`、7 agents | `docs/evidence/p0-pack/2026-11-28-runtime-install-pty.json` |
| `node --test tests/integration/detached-backend.test.ts` | **3/3 pass**：stub、真实 detached、resume、cancel、父进程退出存活 | `docs/evidence/p0-runtime/detached-resume-tests-2026-11-28.txt` |
| `bun run build && npm pack`（runtime/detached） | **PASS**：30.0 KB、4 文件、含 `bundle/detached-runner.js` | `docs/evidence/p0-pack/2026-11-28-detached-resume-install.md` |
| 全量 `node --test`（detached/resume） | **88/88 pass** | `docs/evidence/p0-runtime/detached-resume-tests-2026-11-28.txt` |
| `node --test tests/integration/detached-backend.test.ts`（reattach） | **4/4 pass**：运行中 reattach + cancel | `docs/evidence/p0-runtime/reattach-tests-2026-11-28.txt` |
| `node --test tests/unit/subagent-service.test.ts`（reattach） | **7/7 pass**：外部 handle 纳入 jobs | `docs/evidence/p0-runtime/reattach-tests-2026-11-28.txt` |
| 全量 `node --test`（reattach） | **90/90 pass** | `docs/evidence/p0-runtime/reattach-tests-2026-11-28.txt` |
| 生产 pack（reattach） | **PASS**：31.1 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-reattach-install.md` |
| `node --test tests/unit/subagent-tool.test.ts`（follow-up/reuse） | **5/5 pass**：follow_up、resume、reuse 不执行 | `docs/evidence/p0-runtime/follow-up-reuse-tests-2026-11-28.txt` |
| 全量 `node --test`（follow-up/reuse） | **91/91 pass** | `docs/evidence/p0-runtime/follow-up-reuse-tests-2026-11-28.txt` |
| 生产 pack（follow-up/reuse） | **PASS**：31.5 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-follow-up-reuse-install.md` |
| `node --test tests/unit/subagent-service.test.ts`（parallel） | **8/8 pass**：createMany 原子容量检查 | `docs/evidence/p0-runtime/parallel-tests-2026-11-28.txt` |
| `node --test tests/unit/subagent-tool.test.ts`（parallel） | **6/6 pass**：批量输入顺序 | `docs/evidence/p0-runtime/parallel-tests-2026-11-28.txt` |
| 全量 `node --test`（parallel） | **93/93 pass** | `docs/evidence/p0-runtime/parallel-tests-2026-11-28.txt` |
| 生产 pack（parallel） | **PASS**：32.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-parallel-install.md` |
| `node --test tests/unit/agent-definitions.test.ts`（overrides/skills） | **6/6 pass**：model/thinking/tools/skills 覆盖、缺失 skill 拒绝 | `docs/evidence/p0-runtime/overrides-skills-tests-2026-11-28.txt` |
| 全量 `node --test`（overrides/skills） | **95/95 pass** | `docs/evidence/p0-runtime/overrides-skills-tests-2026-11-28.txt` |
| 生产 `/subagents list`（overrides） | **PASS**：显示实际 model/thinking | `docs/evidence/p0-pack/2026-11-28-overrides-skills-install-pty.json` |
| 生产 pack（overrides/skills） | **PASS**：33.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-overrides-skills-install.md` |
| `node --test tests/unit/agent-definitions.test.ts`（inherit） | **7/7 pass**：global/project context、trust gating、skill catalog | `docs/evidence/p0-runtime/inherit-context-tests-2026-11-28.txt` |
| 全量 `node --test`（inherit） | **96/96 pass** | `docs/evidence/p0-runtime/inherit-context-tests-2026-11-28.txt` |
| 生产 pack（inherit） | **PASS**：34.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-inherit-context-install.md` |
| `node --test tests/unit/agent-definitions.test.ts`（profiles） | **8/8 pass**：profile 展开、scope allow | `docs/evidence/p0-runtime/model-profiles-scope-tests-2026-11-28.txt` |
| `node --test tests/unit/model-scope.test.ts` | **1/1 pass**：inherit 父模型越界拒绝 | 同上 |
| 全量 `node --test`（profiles/scope） | **98/98 pass** | 同上 |
| 生产 pack（profiles/scope） | **PASS**：34.5 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-model-profiles-scope-install.md` |
| `node --test tests/integration/sdk-backend.test.ts`（structured） | **2/2 pass**：合法、非 JSON、schema 不匹配 | `docs/evidence/p0-runtime/structured-output-tests-2026-11-28.txt` |
| `node --test tests/unit/subagent-tool.test.ts`（structured） | **7/7 pass**：outputSchema 透传/structured 返回 | 同上 |
| 全量 `node --test`（structured） | **100/100 pass** | 同上 |
| 生产 pack（structured） | **PASS**：34.8 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-structured-output-install.md` |
| `node --test tests/unit/agent-definitions.test.ts`（optional skills） | **9/9 pass**：metadata-only、需 read | `docs/evidence/p0-runtime/optional-skills-tests-2026-11-28.txt` |
| 全量 `node --test`（optional skills） | **101/101 pass** | 同上 |
| 生产 pack（optional skills） | **PASS**：35.3 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-optional-skills-install.md` |
| `node --test tests/unit/hud.test.ts` | **3/3 pass**：active 摘要、elapsed、last tool、上限 | `docs/evidence/p0-runtime/ui-hud-tests-2026-11-28.txt` |
| 全量 `node --test`（HUD） | **104/104 pass** | 同上 |
| 生产 pack（HUD） | **PASS**：36.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-ui-hud-install.md` |
| `node --test tests/unit/tool-card.test.ts` | **2/2 pass**：compact/expand、batch、fallback | `docs/evidence/p0-runtime/inspector-tool-card-tests-2026-11-28.txt` |
| `node --test tests/unit/inspector-ui.test.ts` | **2/2 pass**：字段、title/Esc | 同上 |
| `uv run probes/p0-pty/product_doctor_probe.py 120 40 inspect` | **PTY pass**：Inspector overlay、Esc 关闭 | `docs/evidence/p0-runtime/inspector-overlay-pty-2026-11-28.json` |
| 全量 `node --test`（Inspector/tool-card） | **108/108 pass** | 同上 |
| 生产 pack（Inspector/tool-card） | **PASS**：37.1 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-inspector-tool-card-install.md` |
| `node --test tests/unit/inspector-ui.test.ts`（live） | **3/3 pass**：每次 render 重新加载 | `docs/evidence/p0-runtime/inspector-live-tests-2026-11-28.txt` |
| `uv run probes/p0-pty/product_doctor_probe.py 120 40 inspect-live` | **PTY pass**：文件 mutation 后 `#3 tool_end` 刷新 | `docs/evidence/p0-runtime/inspector-live-pty-2026-11-28.json` |
| 全量 `node --test`（live Inspector） | **109/109 pass** | 同上 |
| 生产 pack（live Inspector） | **PASS**：37.4 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-inspector-live-install.md` |
| `node --test tests/unit/inspector-ui.test.ts`（scroll/search） | **4/4 pass**：滚动、过滤、live 重载 | `docs/evidence/p0-runtime/inspector-scroll-search-tests-2026-11-28.txt` |
| `uv run probes/p0-pty/product_doctor_probe.py 120 40 inspect-search` | **PTY pass**：`[filter: result]`，退出 0 | `docs/evidence/p0-runtime/inspector-search-pty-2026-11-28.json` |
| 全量 `node --test`（scroll/search） | **110/110 pass** | `docs/evidence/p0-runtime/inspector-scroll-search-tests-2026-11-28.txt` |
| 生产 pack（scroll/search） | **PASS**：38.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-inspector-scroll-search-install.md` |
| `node --test tests/unit/inspector-ui.test.ts`（highlight） | **5/5 pass**：多命中 inverse 高亮 | `docs/evidence/p0-runtime/inspector-highlight-tests-2026-11-28.txt` |
| 全量 `node --test`（highlight） | **112/112 pass** | 同上 |
| 生产 pack（highlight） | **PASS**：40.6 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-inspector-highlight-install.md` |
| `node --test tests/unit/inspector-ui.test.ts`（rich） | **5/5 pass**：wrap、status、highlight | `docs/evidence/p0-runtime/rich-ui-tests-2026-11-28.txt` |
| `node --test tests/unit/tool-card.test.ts`（rich） | **3/3 pass**：图标、分节、wrap | 同上 |
| 全量 `node --test`（rich） | **113/113 pass** | 同上 |
| 生产 pack（rich） | **PASS**：41.2 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-rich-ui-install.md` |
| `node --test tests/unit/run-commands.test.ts` | **2/2 pass**：cancel/steer 参数、history 格式 | `docs/evidence/p0-runtime/run-commands-tests-2026-11-28.txt` |
| 真实 `/subagents history` PTY | **PASS**：overlay + Esc | `docs/evidence/p0-runtime/real-history-pty-2026-11-28.json` |
| 全量 `node --test`（run commands） | **115/115 pass** | 同上 |
| 生产 pack（run commands） | **PASS**：42.0 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-control-real-install.md` |
| `node --test tests/unit/dashboard.test.ts` | **3/3 pass**：两栏、导航、过滤、cancel/steer | `docs/evidence/p0-runtime/dashboard-tests-2026-11-28.txt` |
| 真实 `/subagents dashboard` PTY | **PASS**：两栏渲染、q 关闭 | `docs/evidence/p0-runtime/real-dashboard-pty-2026-11-28.json` |
| 全量 `node --test`（dashboard） | **118/118 pass** | 同上 |
| 生产 pack（dashboard） | **PASS**：43.8 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-dashboard-install.md` |
| `node --test tests/unit/ui-settings.test.ts` | **1/1 pass**：global/canonical/invalid 回退 | `docs/evidence/p0-runtime/configurable-highlight-tests-2026-11-28.txt` |
| `node --test tests/unit/inspector-ui.test.ts`（bold） | **6/6 pass**：inverse/bold 高亮 | 同上 |
| 全量 `node --test`（highlight config） | **120/120 pass** | 同上 |
| 生产 pack（highlight config） | **PASS**：44.3 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-configurable-highlight-install.md` |
| `node --test tests/unit/ui-settings.test.ts`（dashboard） | **PASS**：sort/colors 解析与回退 | `docs/evidence/p0-runtime/dashboard-colors-tests-2026-11-28.txt` |
| `node --test tests/unit/dashboard.test.ts`（colors/sort） | **4/4 pass**：fg + `o` 切换 + 状态排序 | 同上 |
| 真实 dashboard PTY（colors/sort） | **PASS**：渲染/关闭/退出 0 | `docs/evidence/p0-runtime/real-dashboard-pty-2026-11-28.json` |
| 全量 `node --test`（dashboard config） | **121/121 pass** | 同上 |
| 生产 pack（dashboard config） | **PASS**：44.9 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-dashboard-colors-install.md` |
| `node --test tests/integration/process-tree.test.ts` | **1/1 pass**：TERM 忽略 + 2 后代，grace 后 KILL | `docs/evidence/p0-runtime/process-tree-tests-2026-11-28.txt` |
| detached/lease 回归 | **11/11 pass** | 同上 |
| 全量 `node --test`（process tree） | **124/124 pass** | `docs/evidence/p0-runtime/cancel-session-tests-2026-11-28.txt` |
| 生产 pack（process tree） | **PASS**：45.3 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-process-tree-install.md` |
| 真实付费 orphan cleanup（cancel） | **PASS**：luna run 取消后 500ms 内 `sleep 300` 孤儿死亡 | `docs/evidence/p0-runtime/real-orphan-cleanup-2026-11-28.txt` |
| `node --test tests/integration/process-tree.test.ts`（group） | **2/2 pass**：组 leader 退出后 orphan 被 KILL | `docs/evidence/p0-runtime/prototype-spawn-tests-2026-11-28.txt` |
| 真实付费 orphan cleanup（finish） | **PASS**：succeeded 后 500ms 内 orphan 死亡 | `docs/evidence/p0-runtime/real-orphan-finish-2026-11-28.txt` |
| 生产 pack（prototype spawn） | **PASS**：46.4 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-prototype-spawn-install.md` |
| 生产 pack（cancel session） | **PASS**：46.6 KB、4 文件、`subagent tool: active` | `docs/evidence/p0-pack/2026-11-28-cancel-session-install.md` |
| 自然完成 reparent orphan | **PASS**：succeeded 后 500ms 内孤儿死亡 | `docs/evidence/p0-runtime/real-orphan-finish-2026-11-28.txt` |
| `node --test tests/unit/extension-init.test.ts` | **1/1 pass**：HUD 初始化回归 | `docs/evidence/p0-runtime/real-paid-tests-2026-11-28.txt` |
| 真实 foreground subagent | **PASS**：`LIVE_SUBAGENT_TOKEN_42` | `docs/evidence/p0-runtime/2026-11-28-real-paid.md` |
| 真实 detached + wait | **PASS**：`DETACHED_LIVE_TOKEN_17` | 同上 |
| 真实 follow-up/reuse/structured/parallel | **PASS** | 同上 |
| 真实 resume | **PASS**：失败 structured run 后 resume | `docs/evidence/p0-runtime/real-paid-resume-2026-11-28.txt` |
| 真实 reattach | **PASS**：父进程退出后新进程 wait | `docs/evidence/p0-runtime/real-paid-reattach-wait-2026-11-28.txt` |
| 真实 TUI HUD | **PASS**：`Subagents: 1 running` | `docs/evidence/p0-runtime/real-hud-pty-2026-11-28.json` |
| 真实 deepseek foreground | **PASS**：`DEEPSEEK_TOKEN_35` | `docs/evidence/p0-runtime/real-deepseek-foreground-2026-11-28.txt` |
| 真实 deepseek detached | **PASS**：`DEEPSEEK_TOKEN_35` | `docs/evidence/p0-runtime/real-deepseek-detached-2026-11-28.txt` |
| 真实 steer + cancel | **PASS**：reattach → steer → cancel → cancelled | `docs/evidence/p0-runtime/real-steer-cancel-pty-2026-11-28.json` |
| 真实 tool-card | **PASS**：subagent/✓ succeeded/output/token | `docs/evidence/p0-runtime/real-tool-card-pty-2026-11-28.json` |
| 混合模型 parallel | **PASS**：deepseek + codex | `docs/evidence/p0-runtime/real-mixed-parallel-2026-11-28.txt` |
| 真实 runtime Inspector | **PASS**：runtime run runId/state | `docs/evidence/p0-runtime/real-inspector-pty-2026-11-28.json` |
| 全量 `node --test`（real-paid） | **111/111 pass** | `docs/evidence/p0-runtime/real-paid-tests-2026-11-28.txt` |
| 生产 pack（real-paid） | **PASS**：40.4 KB、4 文件、真实 luna 调用 | `docs/evidence/p0-pack/2026-11-28-real-paid-install.md` |
| `python3 probes/p0-pty/governance_pty_probe.py takeover` | **PASS**：F9 用户确认 takeover、旧 controller 失效、后续 cancel | `docs/evidence/p0-pty/governance-takeover-120x40-2026-11-28.txt` |
| `python3 probes/p0-pty/governance_pty_probe.py cleanup` | **PASS**：F7 doctor interrupted、F8 用户确认 cleanup | `docs/evidence/p0-pty/governance-cleanup-120x40-2026-11-28.txt` |
| `python3 probes/p0-pty/control_pty_probe.py reconnect`（Pi 1.6.1） | **PASS**：drop 后立即 F5，RemoteControlExecutor 重试成功 | `docs/evidence/p0-pty/control-retry-120x40-2026-11-28.txt` |
| `node probes/p0-api/event-bus.mjs`（Pi 1.6.1） | **PASS**：双扩展 request/reply、session 隔离、抛错 subscriber 隔离 | `docs/evidence/p0-api/event-bus-2026-11-28.txt` |
| `/tmp/pi160/node_modules/.bin/pi --version` | 1.6.0 | 本文件 §2 |
| `~/.bun/bin/pi --version` | 1.7.0（漂移） | 本文件 §2 |
| `.baseline/pi161/node_modules/.bin/pi --version` | 1.6.1（pinned） | `docs/evidence/p0-a/2026-11-28-pi-1.6.1-pinned.md` |
| 1.6.1 真实付费 orphan finish | **PASS**：succeeded 后 500ms 内死亡 | `docs/evidence/p0-a/2026-11-28-pi161-paid-orphan.md` |
| 1.6.1 真实付费 orphan cancel | **PASS**：cancelled 后 500ms 内死亡 | 同上 |
| 1.6.1 PTY 20x2 / 30x10 | **PASS**；10x2 上游启动布局限制 | `docs/evidence/p0-a/2026-11-28-pi161-narrow-pty.md` |
| 1.6.1 follow-up | **PASS**：`FOLLOW_OK`、同 session、cleanup confirmed | `docs/evidence/p0-a/2026-11-28-pi161-resume-followup.md` |
| 1.6.1 resume | **PASS**：failed 源 run resume 为 `RESUME_OK` | 同上 |
| 1.6.1 cancelled → resume | **PASS**：取消保留 sessionPath，resume 输出 `RESUME_AFTER_CANCEL` | `docs/evidence/p0-a/2026-11-28-pi161-cancel-resume.md` |
| P0-02 dispose/thinking（1.6.1） | **PASS（faux 切片）**：listener 3→0；thinking effective `high`；缓存 timer 未触发 | `docs/evidence/p0-b/2026-11-30-dispose-thinking.md` |
| P0-02 真实 provider dispose | **PASS（单次）**：luna 流式 prompt 后 dispose，无 socket 残留 | `docs/evidence/p0-b/2026-11-30-real-provider-dispose.md` |
| P0-02 real thinking | **PASS**：luna thinking+text，reasoning 18 tokens | `docs/evidence/p0-b/2026-11-30-real-cache-thinking.md` |
| P0-02 cache timer | **PASS（faux）**：scheduled→dispose→inactive，越过调度点未 warm；真实 provider 仍 provider-limited | `docs/evidence/p0-b/2026-11-30-faux-cache-timer.md` |
| P0-02 pre-dispatch | **PASS**：直接+嵌套 `ctx.executeTool` 均 block，canary=0 | `docs/evidence/p0-b/predispatch-nested-2026-11-30.json` |
| P0-02 跨进程 identity | **PASS**：两个 PID 共享 sessionId/entry ids，无重放 | `docs/evidence/p0-b/cross-process-identity-2026-11-30.json` |
| P0-02 TS 签名编译 | **PASS**：SDK 1.6.1 + tsc 5.9.3 exit 0，negative control TS2322 | `docs/evidence/p0-b/typecheck-2026-11-30.txt` |
| P0-02 总门禁 | **passed**：独立复审 PASS；cache lifetime 仍 provider-limited | `docs/evidence/p0-b/2026-11-30-review-gaps.md` |
| P0-08 2h clean abort | **PASS（faux）**：7,504,721ms，12 点，lease 0/无残留 | `docs/evidence/p0-08/2026-11-30-multihour-clean.md` |
| P0-08 real luna 1h clean abort | **PASS**：3,605,093ms，lease 0/无残留 | `docs/evidence/p0-08/2026-11-30-real-hour-clean-luna.md` |
| P0-08 real daily reviewer | **PASS（B/D paired usage）**：B 5670/46 + D 434/127；不是 token 500 对照 | `docs/evidence/p0-08/2026-11-30-daily-active-hud.md` |
| P0-08 active HUD | **PASS**：10.024s，1 次 setWidget，0.0998Hz | 同上 |
| P0-08 token/PTY 重绘 | **PASS（partial）**：+262 tokens；纯 UI 0/0；idle 0.6Hz、dashboard 0.2Hz、active HUD 0.1Hz | `docs/evidence/p0-08/2026-11-30-renderer-token-redraw.md` |
| P0-08 真实 TUI render | **PASS（组件体）**：card 0.027ms、inspector 0.202ms P95 | `docs/evidence/p0-08/2026-11-30-real-tui-render.md` |
| P0-08 独立评审（首次） | **FAIL**：方法/端点/render/cleanup/预算需重做 | `docs/evidence/p0-08/2026-11-29-performance-budget-proposal.md` |
| P0-08 独立评审（第 6 次） | **PASS**：daily/active HUD/render boundary/UDS/luna 1h 全部复核 | `performance-budget.json` |
| P0-08 预算冻结 | **PASS**：`frozen:true`，用户/P008Review 签收 | `performance-budget.json` |
| P0-06 真实 dashboard cancel | **PASS**：活跃 run，c/y → cancelled；主题 `info` 崩溃修复 | `docs/evidence/p0-runtime/2026-11-30-dashboard-real-cancel.md` |
| P0-08 editor-ready 30 对（最终） | **初测**：B 230.5ms/136,528KiB；A 278.15/157,720；D 225.55/131,592；B−D +4.3ms；绝对门槛 270/295 排除 A | `docs/evidence/p0-08/2026-11-30-editor-ready-30pairs-final.md` |
| P0-08 C（OMP）清洁 3 次 | **仅参考**：OMP 19.1.1 不同 host/TUI/provider；255–264ms，370,944–388,432KiB，exit 0 | `docs/evidence/p0-08/baseline-C-clean-3samples-2026-11-29.json` |
| P0-08 1/2/4 并发 ×5 | **PASS（初测）**：ready 333/382/470ms，lease/fd 0，无残留 | `docs/evidence/p0-08/concurrency-repeat-5x-2026-11-30.json` |
| P0-08 UDS socket active/cleanup | **PASS**：活跃 runner socket 1/2/4，cleanup 0 | `docs/evidence/p0-08/concurrency-uds-2026-11-30.json` |
| P0-08 100 串行 | **PASS（初测）**：100/100，331/355ms，lease/handle 0 | `docs/evidence/p0-08/serial100-2026-11-30.json` |
| 1.6.1 dashboard 20x40 | **PASS**：单栏 fallback、打开/关闭/退出 0 | `docs/evidence/p0-runtime/2026-11-28-pi161-narrow-dashboard.md` |
| 1.6.1 HUD belowEditor 120x40 | **PASS**：`Subagents:` + running 行 | `docs/evidence/p0-runtime/2026-11-28-hud-below-editor.md` |
| 1.6.1 HUD 20x40 | **PASS**：`Subagents: 1 active` 单行降级 | `docs/evidence/p0-runtime/2026-11-28-hud-below-editor.md` |
| 启动期取消 | **PASS**：cancel 返回 cancelling，迟到 handle 被 abort | `docs/evidence/p0-runtime/2026-11-28-cancel-startup.md` |
| `npm view pi-subagents@0.90.0 gitHead dist.integrity` | 见 §3 | R |
| `shasum -a 256` 各文件 | 见上表 | R |

> 历史快照（2026-11-27）：以下 P0-B/P0-C/P0-D/P0-E 项后续已执行；最新状态见 `docs/evidence/p0-a/2026-12-01-p0-a-closeout.md` 与 `docs/implementation-status.md`。

## 7. 结论（2026-11-27 快照）

- V1.3 的核心版本基线在本机**部分成立**：Pi 1.6.1 存在但不是默认 PATH；Gate 实际 0.2.0（已是 latest）而非 0.1.6；pi-ui 实际顶层 0.5.0，但用户选定最新 0.9.0 为基线。
- 所有依赖真实 SDK/PTY/pack 的 gate 仍为 pending。
- 历史快照（2026-11-27）：Pi 1.6.1 已固定，A/C/D 后续已由 P0-08 记录；Gate R2/R3 按 P0-05 残余风险处理。

## 8. P6 当前实现基线（2026-12-02）

| 项 | 当前值 |
|---|---|
| 本仓 peer | `@earendil-works/pi-coding-agent >=1.6.1 <2`；`typebox >=1.0.0 <2` |
| 本机实际 Pi | 1.7.0 (`/Users/jackice/.bun/bin/pi`) |
| 已装 `@jackice/pi-ui` | 0.9.3 |
| 已装 `@jackice/pi-tool-ui` | 1.2.6 |
| pi-tool-ui 嵌套 pi-ui | 0.9.3；另验 0.5.0 顶层共存 |
| 已装 Gate | 0.2.0 |
| Compressor | `dotfiles/pi/.pi/agent/extensions/pi-shell-compressor` |
| 工具 schema | `docs/schema.md` |
| Gate 已知限制 | R2/R3 上游 pre-spawn race |

## 4. 后台运行宿主限制（2026-12-10）

`pi-subagents` 的 detached 后台只在**当前 Pi CLI 以 Node 启动**时可用：父进程从真实 `process.argv[1]` 识别宿主，子进程用 Node 的 `registerHooks` 把 runner 的两个宿主导入锚定到该宿主。Bun 编译的单文件 `pi`、非 Node 包装或无 `bin.pi` 的宿主会快速失败（`DETACHED_HOST_UNAVAILABLE`），不回退到前台、不复制 SDK、不自动寻找旧 Pi。前台任务不受影响。
