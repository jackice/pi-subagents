# P0-03 real provider abort

- 日期：2026-11-30
- 模型：`openai-codex/gpt-6-luna`
- 状态：**PASS**

流式 prompt 800ms 后 `session.abort()`：

| 项 | 结果 |
|---|---|
| elapsed | 806ms |
| promptError | null |
| stopReason | `aborted` |
| textLength | 0 |
| usage | 0/0 |
| events | message_start, message_end, turn_end, agent_end |

真实 provider abort 未挂起、无终态文本。

证据：`real-abort-2026-11-30.json`
