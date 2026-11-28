# Context / skill inheritance

- 日期：2026-11-28
- 范围：`inheritProjectContext`、`inheritGlobalContext`、`inheritSkills`
- 状态：可用

## 实现

| 开关 | 行为 |
|---|---|
| `inheritGlobalContext` | 读取 `<agentDir>/AGENTS.override.md` 或 `AGENTS.md`/`CLAUDE.md`，追加到 child system prompt |
| `inheritProjectContext` | 仅在 `ctx.isProjectTrusted()` 时读取 cwd 及其父目录的 context 文件，按根到 cwd 顺序 |
| `inheritSkills` | 注入受信 skills catalog（name/description/path），不自动加载全文 |
| 限制 | 单 context 文件 64 KiB，总计 128 KiB；symlink 拒绝 |
| 默认 | `inheritProjectContext=true`、`inheritGlobalContext=false`、`inheritSkills=false`，可被 `agentOverrides` 覆盖 |
| detached | 继承后的文本随 manifest 序列化，子进程使用同一内容 |

## 验证

| 检查 | 结果 |
|---|---|
| global + project context | PASS |
| 未信任项目时排除 project context | PASS |
| skill catalog | PASS，包含 name/description/path |
| 全量测试 | **96/96 pass** |
| 生产列表 | 7 agents，model/thinking 正确 |
| 生产包 | 34.0 KB；`subagent tool: active` |

证据：

- `inherit-context-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-inherit-context-install-pty.json`

## 限制

- 只支持 required skills 全文；optional skills 仍不加载。
- Skill catalog 是文本目录，不是 SDK 原生 catalog；无 digest drift 记录。
- Project context 仅在 trust 时继承；未信任项目仍可被普通 read 工具读取。
- 不提供文件级沙盒。
