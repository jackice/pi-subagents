# H9 Review Handoff

**目标**
- 只读复核 Unified UI & Observability 的最终候选实现，重点验证观察授权、reader/observer 安全、Hub/Transcript 生命周期与命令路由无回归。
- 不评审视觉细节与人工 IME 签收（这些仍 pending）。

**范围**
- pi-subagents：`src/observation/attempt-transcript.ts`、`src/observation/transcript-observer.ts`、`src/ui/hub.ts`、`src/integration/command-router.ts`、`src/integration/history-snapshot.ts`、`src/storage/run-store.ts`（readonlySnapshot）、`src/runtime/sdk-backend.ts`、`src/runtime/subagent-service.ts`、`src/runner/detached-runner.ts`、`index.ts`
- pi-ui：`src/components/markdown-view.ts`、`split-pane.ts`、`scroll-viewport.ts`、`tree-list.ts`、`panel.ts`、`status-line.ts`
- 测试：`tests/unit/attempt-transcript.test.ts`、`transcript-observer.test.ts`、`hub.test.ts`、`history-readonly.test.ts`、`history-snapshot.test.ts`、`observation-scope.test.ts`、pi-ui 对应单测
- Out of scope：人工 Ghostty/tmux IME、真实用户视觉、发布操作、无关历史代码风格

**计划依据**
- `dotfiles/docs/pi-subagents/pi-subagents-unified-ui-observability-plan-v1.2.2.md`
- §6.2 只读历史、§6.4 观察身份、§7 reader/live、§9.3 H5、H6/H8 门禁

**实现摘要**
- 新增 `RunStore.readonlySnapshot`：不加载/不修复/不写，返回所有 attempt 与损坏报告。
- 新增 observation binding：inline 在 prompt 前持久化 `sessionPath/nativeSessionId/startAnchor`；detached 写 `observation.json`。
- 新增有界 reader/observer：2 MiB/240 records、64/32 KiB 截断、canonical root/symlink 拒绝、事件合并、gap catching-up。
- Hub `t` 打开 Transcript；Transcript 与 Hub 同 overlay；Esc stop observer；不取消任务。
- 命令路由：bare/dashboard/status→Runs，list→Agents，unknown 不落 reconcile。
- HUD 迁移到 StatusLine；MarkdownView 有限安全语法。

**验证证据**
- pi-subagents：`bun run typecheck` 通过；`bun run test` 508/508。
- pi-ui：typecheck 通过；vitest 369/369；compat 71/71。
- H4/H9 自动门禁：117 项 U/G/C 断言、preinstall installEligible=true、postinstall releasePass=true。
- PTY：H0/H3/H4 矩阵、H5 busy/resume/detached/disconnect/branch 全部 PASS。
- Remaining risks：真实 IME/视觉、lease 切换、逐 token delta、自定义 reviewer 未签字。
