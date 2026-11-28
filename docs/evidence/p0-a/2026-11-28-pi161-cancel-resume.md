# Pi 1.6.1 取消后 resume

- 日期：2026-11-28
- executable：`.baseline/pi161/node_modules/.bin/pi`（1.6.1）
- 模型：`openai-codex/gpt-6-luna`
- 结论：**取消后保留 sessionPath，resume PASS**

## 1. 根因

取消路径有两处丢弃 session：

1. `sdk-backend` 的 abort 分支只返回 `{error:'cancelled'}`；
2. `subagent-service.reattach` 在 `cancelling` 分支提前 return，未写入 `result.sessionPath`。

修复后 `result.json` 与 store 均保留同一 JSONL。

## 2. 实测

| 项 | 值 |
|---|---|
| source run | `bda0f932-87fe-4048-bffb-9ed4cb6a0830` |
| source state | `cancelled` |
| source sessionPath | `/Users/jackice/.pi/agent/subagents/sessions/2026-11-28T15-03-51-223Z_01a222af-1cb7-7729-9b5b-8d79a0b4a13a.jsonl` |
| resume run | `d4294ac7-90f2-47a2-a2c4-023bc2c76c71` |
| resume state | `succeeded` |
| output | `RESUME_AFTER_CANCEL` |
| parentRunId | source runId |
| session | 同一 JSONL |
| cleanup | confirmed |

证据：

- `pi161-cancelresume-start-2026-11-28.txt`
- `pi161-cancelresume-cancel-2026-11-28.txt`
- `pi161-cancelresume-resume-2026-11-28.txt`

## 3. 测试与包

| 检查 | 结果 |
|---|---|
| service reattach 取消测试 | PASS |
| detached 取消 session 测试 | PASS |
| 全量测试 | **124/124 pass** |
| 生产包 | 46.6 KB，4 文件，`subagent tool: active` |
| PI 1.6.1 `/subagents list` | PASS |

证据：`docs/evidence/p0-runtime/cancel-session-tests-2026-11-28.txt`、`docs/evidence/p0-pack/2026-11-28-cancel-session-install.md`。

## 4. 未完成

- 未测取消后立即 resume 与 runner 清理完成之间的竞态。
- 未测重复 resume、并发 resume、旧 session 迁移。
