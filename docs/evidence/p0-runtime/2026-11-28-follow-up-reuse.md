# Follow-up 与 reuse

- 日期：2026-11-28
- 范围：terminal run 的 follow-up、session resume 语义分离、结果复用
- 状态：核心可用

## 实现

| 动作 | 规则 |
|---|---|
| `follow_up` | 仅 `succeeded`；必须存在 `sessionPath`；新 attempt 继续同一 native session，`parentRunId` 指向源 run |
| `resume` | 仅 `failed` / `cancelled` / `interrupted`；同样要求 `sessionPath`；新 attempt，不重放旧副作用 |
| `reuse` | 仅 `succeeded` 且 cleanup confirmed；不创建 SDK Session、不启动 runner、不调用模型；`modelRequests=0`，`reusedFrom` 指向源 run |
| 输出 | `formatRun` 暴露 `sessionPath`、`parentRunId`、`reusedFrom` |

## 验证

| 检查 | 结果 |
|---|---|
| follow-up 成功 run | PASS，新 attempt 输出 `FOLLOWED` |
| resume 失败 run | PASS，新 attempt 输出 `SECOND` |
| reuse | PASS，无新 backend 调用，输出复用，`modelRequests=0` |
| 全量测试 | **91/91 pass** |
| 生产包 | 31.5 KB；`subagent tool: active` |

证据：

- `follow-up-reuse-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-follow-up-reuse-install-pty.json`

## 限制

- reuse 只复制 output/usage 标记，不校验 outputSchema/correlation 或源结果 hash。
- follow-up 只能从已终态成功 run 开始；运行中 steer 仍用 `steer`。
- 没有链式 reuse、自动重试或跨进程输出模式。
- `resume` 的状态门槛与 `follow_up` 分离，但都依赖已持久化 native session。
