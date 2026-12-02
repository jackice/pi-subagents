# pi-subagents 最终交付清单与残余风险

- 日期：2026-12-02
- 仓库：`/Users/jackice/dev/src/github.com/jackice/pi-subagents`
- 分支：`main`
- 交付提交：本文档所在提交
- npm 包：`@jackice/pi-subagents@0.1.0`
- 当前本地生产路径仍为 `0.0.0-p0.1`

## 1. 完成范围

| 阶段 | 状态 |
|---|---|
| P0 基线/探针 | 完成 |
| P1 agent/schema | 完成 |
| P2 admission/executor/result/control | 完成 |
| P3 lease/reconnect/cancel/resume/history | 完成 |
| P4 worktree/Gate/UI/API | 完成，R2/R3 按决策接受 |
| P5 skills/templates/SDD | 完成 |
| P6 矩阵/安全/性能/pack/试用/文档 | 完成 |

| Gate | 状态 |
|---|---|
| G0 | passed |
| G1 | passed |
| G2 | passed |
| G3 | passed |
| G4 | passed |
| G5 | passed |
| G6 | passed（用户签收） |

## 2. 核心交付物

### Runtime

- `src/runtime/subagent-service.ts`
- `src/runtime/detached-backend.ts`
- `src/runtime/sdk-backend.ts`
- `src/runtime/process-tree.ts`
- `src/runtime/lease.ts`
- `src/runtime/command-once.ts`
- `src/runtime/capacity.ts`

### Storage / SDD

- `src/storage/run-store.ts`
- `src/integration/sdd.ts`
- `src/integration/sdd-command.ts`
- `src/integration/chain.ts`
- `src/integration/review-package.ts`

### Worktree

- `src/worktree/manager.ts`

### API / Tool

- `src/api/facade.ts`
- `src/integration/subagent-tool.ts`
- `src/integration/tool-schema.ts`

### Skills / Agents

- `skills/LICENSE`
- `skills/NOTICE.md`
- `skills/{brainstorming,writing-plans,test-driven-development,systematic-debugging,verification-before-completion,receiving-code-review,subagent-driven-development}`
- `src/definitions/builtin-agents.ts`
- `src/definitions/review-schema.ts`

### UI

- `src/ui/tool-card.ts`
- `src/ui/hud.ts`
- `src/ui/inspector.ts`
- `src/ui/dashboard.ts`
- `src/ui/format.ts`

### Commands

- `/subagents status`
- `/subagents list`
- `/subagents dashboard`
- `/subagents history [limit] [offset]`
- `/subagents cancel <runId>`
- `/subagents steer <runId> <message>`
- `/subagents confirm <runId>`
- `/subagents resume <runId> [task]`
- `/subagents sdd status <deliveryId>`
- `/subagents doctor`
- `/subagents cleanup`
- `/subagents reconcile`
- `/subagents inspect`

### 文档 / 证据

- `README.md`
- `CHANGELOG.md`
- `docs/schema.md`
- `docs/compatibility.md`
- `docs/implementation-status.md`
- `docs/decisions.md`
- `docs/evidence/p0..p6`
- `docs/evidence/g5`
- `docs/evidence/g6/2026-12-02-g6-matrix.md`
- `docs/upstream/2026-12-02-pi-pre-spawn-abort.md`

### 探针

- `probes/p4-03/pi-tui-smoke.py`
- `probes/p4-03/pi-tui-dashboard.py`
- `probes/p4-03/pi-tui-resume.py`
- `probes/p4-04/pi-tool-ui-combo.py`
- `probes/p4-04/mixed-pi-ui.py`
- `probes/p4-05/pi-tui-api.py`

## 3. 最终验证

| 项 | 结果 |
|---|---|
| `npm test` | 187/187 pass |
| `tsc --noEmit` | 0 errors |
| `bun build` | 成功 |
| pack clean install | 通过 |
| peer 解析 | 通过 |
| 真实 Pi TUI help | 通过 |
| dashboard cancel/steer | 通过 |
| resume | 通过 |
| 第二扩展 API | 通过 |
| TODO/Prompt/Hashline/Compressor 组合 | 通过 |
| 混合 pi-ui 0.5.0/0.9.3 | 通过 |
| PTY 40/80/120 + ANSI | 通过 |
| 极窄 0/1/2/10 | 通过 |
| 性能/泄漏 | 冻结预算 + 当前并发 smoke 通过 |

## 4. 生产状态

- npm 生产入口：`npm:@jackice/pi-subagents@0.1.0`
- Gate 路径：`~/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts`
- 用户已签收 G6；
- 备份保留：
  - `~/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339`
  - `~/.pi/agent/backups/pi-subagents-candidate-20261202-182442`
  - `~/.pi/agent/backups/pi-subagents-candidate-20261202-183824`
- settings 备份：`~/.pi/agent/settings.json.bak-20261202-203507`

## 5. 残余风险（已接受/非阻断）

### 安全

- Gate R2/R3：`signal.aborted → await fsAccess → spawn` 取消微窗口仍存在；按 `R2R3-DESIGN-01` 接受，不声明授权-spawn 原子性。
- P6-01 follow-up：
  - legacy lease 无 owner 字段；
  - journals/RunStore/identity/worktree root symlink/ownership 检查不完整；
  - Gate fallback 未校验 version/source；
  - branch 级 owner 与 reuse digest 未完整；
  - `formatHistory`/tool card error/lastTool 换行折叠已修；
- 取消回执不保证副作用已消失。

### 可靠性/资源

- `RunStore` 全量覆写，多 session 并发可能丢记录；
- capacity `start=null` 槽回收边界已收紧；
- `child.kill` 已在 await 后二次复核 start identity；
- socket 临时目录未自动清理；
- event-stream 固定 100ms 无退避重连；
- `server.close` 可能等待客户端连接。

### 迁移/SDD

- 旧 attempt 以文件保留，但 `runs.json/jobs` 仍以 runId 为 key，旧 attempt 不可按 API 查询；
- F36 使用 deterministic backend，不是完整真实 SDD 长流程；
- 旧 `pi-subagents@0.90.0` 的 workflow/chain 字段仅按当前证据覆盖，未覆盖的旧脚本仍应显式阻断；
- 用户全局 skills 与包内同名时，Pi 优先 user 来源，包内标记 skipped。

### 性能证据

- 2h/luna/30-pair editor-ready 复用 2026-11-30 冻结预算；
- 本轮只重新跑了并发清理 smoke，未重新跑完整长期/真实付费矩阵。

### 工具/流程

- 无独立 lint 脚本；
- import boundary 未自动检查；
- 最终安全/文档 Reviewer 已执行，但残余 follow-up 未逐项关闭。

## 6. 回滚

1. 停用当前生产包；
2. 从 `~/.pi/agent/backups/` 选择备份恢复；
3. 更新 `~/.pi/agent/settings.json` 的 packages 路径；
4. 启动 Pi TUI，验证 `/subagents help`；
5. 确认旧后台运行/租约清理后再切换。
