# ADR-000 — Build vs. Fork vs. Adopt

- 状态：**draft / 用户未决定**
- 日期：2026-11-27
- 决策点：U01（v1.3 §0.2、§11）
- 影响门禁：P0-A 记录，P0-F 复核；未关闭前不得冻结生产契约

## 背景

v1.3 要求：

- D01 前台阻塞 + 后台独立进程；
- D02 Markdown + canonical JSON，配置与运行快照分离；
- D03 精确工具白名单、显式受信扩展、默认无 ambient/递归/间接工具；
- D04 原生 Pi `AgentSession`、`ModelRuntime`、Tools、Compaction，不自研 Agent Core；
- D05 Bash 策略归 pi-approval-gate，child 危险/未知 Bash 无 UI 立即拒绝；
- D06 pi-ui 纯组件、pi-tool-ui 可选 adapter、TODO 归主 Session；
- D07 持久化、后台 reattach、resume/follow-up/steer/cancel/退出证明为硬门禁；
- D09 不做 Workflow/Goal/Studio、通用 RPC/daemon、数据库、分布式调度；
- D10 真实 SDK/PTY/pack/故障注入/上游对照/用户签收。

## 实际上游证据（pi-subagents 0.90.0）

| 事实 | 证据 |
|---|---|
| 规模 | `src/` 7.6 MiB、`bundle/` 4.1 MiB |
| 公开入口 | 根入口 + 16 个子路径（`./agents`、`./preflight`、`./capability-ceiling`、`./control-channel`、`./background-work`、`./inspectors`、`./workflow-resources` 等） |
| 内置角色 | 13 个，含 6 个 external CLI adapter（Codex/Claude Code/Cursor） |
| 功能面 | workflow scripts、missions/schedules、watchdog、fleet UI、inspectors（tmux/Ghostty/Herdr）、intercom、project panes、external job/run provider |
| 安全接缝 | launch preflight、capability ceiling、required child extensions、child tool plan、permissions |
| UI 接缝 | `inlineToolDisplay`、`mainWindowRenderer`、`fleetView` 等配置；无公开 pi-ui 卡片组合 API |
| 生命周期 | `autoResume` 默认 true；completion wake；async retention；run/status/result 持久化 |
| 许可 | MIT（Copyright (c) 2026 Nico Bailon），允许 fork，但复制需保留归属 |
| 发布节奏 | CHANGELOG 520 KiB；registry 0.90.0；gitHead `f8248a7…` |

## 方案比较

| 维度 | A. 薄封装 0.90.0 | B. Fork | C. 独立实现（当前候选） |
|---|---|---|---|
| 执行内核 | 直接复用成熟 Session/executor | 复用并可改 | 必须重新实现并证明 |
| 启动/恢复/幂等 | 已有 async resume/retention/reuse | 可改 | 必须重新证明，风险最高 |
| 精确工具白名单 | 已有 capability ceiling/preflight，但存在 MCP/间接工具差异 | 可改 | 按 v1.3 设计，可控 |
| Gate headless | 可用 required child extensions，但 headless 行为未证 | 可改 | 可控，但需自建注入路径 |
| pi-ui 卡片/HUD/Inspector | **无公开组合接缝**；只能配置上游自有 renderer | 可改，但需深入上游 TUI | 自有 UI，符合 D06 |
| 状态契约 | 上游自有 DTO/生命周期，非本项目 canonical | 可投影，但耦合 | 自有 canonical DTO |
| 范围控制（D09） | missions/watchdog/workflow 等仍随包存在，只能禁用 | 可删除，但合并成本高 | 干净，但全部自证 |
| 维护边界 | 跟随上游发布与安全修复 | 持续 merge + 安全修复 + UI 分叉 | 自有节奏 |
| 许可/归属 | 依赖上游 | MIT，需保留 NOTICE | 不复制代码则无衍生负担 |
| 主要风险 | UI/状态/范围受公开接缝限制 | 长期合并债务；0.90.0 功能面过大 | 重新证明可靠性，可能超预算 |

### 关键判断

1. **薄封装不是“零成本”**：执行可靠性可以直接继承，但 D06 的 pi-ui 卡片/HUD/Inspector 没有公开替换接缝；要满足自有 UI 最终仍会走向 fork 或旁路 UI，形成“双 UI/双状态”风险。
2. **Fork 能同时满足执行与 UI**，但 7.6 MiB 源码、13 个角色、missions/watchdog/workflow/inspectors/intercom 等功能面会长期进入维护范围；与 D09 的“精简、自有边界”相反。
3. **独立实现是 v1.3 的候选路线**，边界最干净，但必须自证 startup authorization、revival lease、process close、resume/steer、Gate 取消、IPC、PTY 与性能；任何硬门禁失败都不能用“继续重写”掩盖。

## 推荐

**推荐 U01 = 独立实现（C），但附带止损条件：**

- P0-A 并行保留薄封装可行性评估（已完成静态评估；不写代码）。
- P0-B/C/D/E 必须按预算证明：真实 SDK executor、detached IPC/身份、native resume/steer、Gate headless、PTY 实时控制。
- 若独立实现任一硬门禁失败且无法在预算内修复，**切换到薄封装或 fork**，保留上游，不强行重写。
- 不把“已选择独立实现”解释为“允许复制上游代码”；参考实现须锁 commit、保留 MIT 归属。

## 后果

- P0-F 前不冻结物理后端、锁/IPC、模块边界。
- P1 不开始生产 schema 冻结。
- 用户需在 U01 明确选择；未决定时仅允许 P0 探针与文档。

## 待用户确认

- U01 是否接受“独立实现 + 失败切回薄封装/fork”的条件式推荐？
- 若不接受薄封装/fork 作为 fallback，是否接受独立实现失败即停止、继续使用 0.90.0？
