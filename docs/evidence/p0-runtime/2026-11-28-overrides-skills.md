# Agent overrides 与 required skills

- 日期：2026-11-28
- 范围：`<agentDir>/settings.json` 的 `subagents` 覆盖、required skill 预加载
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| 默认覆盖 | `defaultModel`、`defaultThinking` 填充未显式配置的 agent |
| agent 覆盖 | `agentOverrides[id]` 的 `model/thinking/tools/skills` 覆盖定义 |
| skills | 从 `<agentDir>/skills/<name>/SKILL.md` 读取；trusted project 的 `.pi/skills` 可覆盖同名 |
| 限制 | 单 skill 32 KiB，总 96 KiB；symlink 拒绝；缺失 required skill 直接报错 |
| 注入 | skill 正文追加到 child system prompt；detached manifest 携带同一内容 |
| 产品验证 | `/subagents list` 显示实际 model/thinking/tools |

## 验证

| 检查 | 结果 |
|---|---|
| settings 覆盖 | PASS |
| required skill 预加载 | PASS |
| 缺失 skill 拒绝 | PASS |
| 全量测试 | **95/95 pass** |
| 生产列表 | `architect model=openai-codex/gpt-6.1-sol`、`worker model=openai-codex/gpt-6-luna` |
| 生产包 | 33.0 KB；`subagent tool: active` |

证据：

- `overrides-skills-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-overrides-skills-install-pty.json`

## 限制

- 只处理旧配置的 `model/thinking/tools/skills`；`inheritProjectContext/inheritGlobalContext/inheritSkills` 等未实现。
- 只支持 required skills；optional skills catalog 未实现。
- skills 内容按文本预加载，不提供文件级沙盒或 digest drift 记录。
- 项目 trust 仅通过 `ctx.isProjectTrusted()`；项目资源仍不能扩大宿主权限。
