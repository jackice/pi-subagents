# Pi 1.6.1 resume / follow-up

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- model：`openai-codex/gpt-6-luna`

## 1. follow-up

| 项 | 值 |
|---|---|
| source | `b5689e4b-09a8-4ce7-805c-3d284eb6d30e`（succeeded） |
| child | `0542230d-a6dd-48d9-ab2d-cee79a229d67` |
| output | `FOLLOW_OK` |
| session | 同一 JSONL |
| cleanup | confirmed |

证据：`pi161-followup-2026-11-28.txt`。

## 2. resume

用结构化输出失败制造 failed session：

| 项 | 值 |
|---|---|
| source | `62d7af14-823a-4646-be9b-febd63ab9f00`（failed，`structured output is not valid JSON`） |
| child | `8802119e-bf60-4a50-873c-b6399d1aa8d2` |
| output | `{"x":"RESUME_OK"}` |
| structured | `{"x":"RESUME_OK"}` |
| session | 同一 JSONL |
| cleanup | confirmed |

证据：`pi161-resume-source-failed-2026-11-28.txt`、`pi161-resume-2026-11-28.txt`。

## 3. 限制

- 取消的 run `4f7416b9-708d-48f0-800e-a0f862950d4b` 的 `sessionPath=null`，`resume` 返回 `run has no resumable session`。取消路径没有保留可恢复 session；需要后续修复或在文档中标记不可恢复。
- 未测并发 resume/follow-up、父 run 关联、迁移旧 session。
