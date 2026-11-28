# 核心 subagent runtime

- 日期：2026-11-28
- 范围：agent 定义、foreground/background 子会话、队列、取消/steer、快照持久化
- 状态：核心可用；不是完整 v1.3 runtime
- 后续：detached/resume 见 `2026-11-28-detached-resume.md`

## 实现

| 模块 | 内容 |
|---|---|
| `src/definitions/agents.ts` | 读取 `name/description/tools/model/thinking` 旧格式；递归 4 层、128 定义、64 KiB；同根重复拒绝；symlink 跳过 |
| `src/runtime/subagent-service.ts` | `queued → starting → running → terminal`；foreground/background；maxConcurrent=2、maxQueued=8；cancel/steer/wait/status |
| `src/runtime/sdk-backend.ts` | 真实 `createAgentSession`；精确工具 allowlist；`noExtensions/noSkills/noContextFiles`；bash 必须加载并验证 approval gate |
| `src/integration/subagent-tool.ts` | `subagent` 工具：`list/run/status/wait/cancel/steer` |
| `src/storage/run-store.ts` | `<agentDir>/subagents/runtime/runs.json` 原子快照；重启未完成 run → interrupted |
| `index.ts` | 注册工具；`/subagents list` 显示 agent 与工具 active 状态 |

## 验证

| 检查 | 结果 |
|---|---|
| 定义解析/覆盖/重复/symlink | 4/4 unit pass |
| 队列/并发/取消/steer/恢复 | 6/6 unit pass |
| 工具 list/run/status/wait | 3/3 unit pass |
| 快照 roundtrip | 1/1 unit pass |
| 真实 SDK faux child + read | 1/1 integration pass |
| 真实 approval gate + bash | 1/1 integration pass（`printf` 通过） |
| 全量 | **83/83 pass** |
| 生产安装 | 解包安装后 `/subagents list` 显示 `subagent tool: active` 与 7 个 agent |

证据：

- `runtime-core-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-runtime-install-pty.json`

## 限制

- 不支持 reattach/follow-up/reuse、parallel batch（detached 与 resume 已由后续实现补充）。
- 不支持 model profile、skills/context 继承、扩展白名单、项目级权限模型。
- 只有旧 frontmatter 子集；canonical v1 schema、MCP/custom tools、UI/审批转发未实现。
- Bash 安全性依赖已安装 Gate 通过加载与 source 检查；不宣称 OS sandbox。
