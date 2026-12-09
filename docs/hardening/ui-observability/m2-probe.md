# M2 / H5 观察探针（首轮）

- 时间：2026-12-09
- 目标宿主：Pi 1.8.0（隔离 agentDir）
- 候选：pi-ui 0.11.2 + pi-subagents 0.3.1 bundle
- 结论：**H5-A 通过；H5-B 仅完成“运行中已提交内容可见 + 关闭后不重复执行”切片，精确 A→B、切支和 detached 重连尚未通过，H6 不得开工。**

## 探针组成

| 文件 | 作用 |
|---|---|
| `tests/pty/h5-busy-probe.ts` | `alt+g` 公开快捷键；Hub/Transcript 两页最小 overlay；读取 child session JSONL |
| `tests/pty/h5-child-provider.ts` | 子会话 faux provider：先 `read` 工具调用，再慢速 assistant 文本 |
| `tests/pty/h5-busy.py` | 真实 Pi PTY：启动前台 Task、打开 overlay、观察已提交内容、关闭后等待终态 |

## H5-A：前台 busy 入口

实际演练：

1. 前台 `task` 已进入 execute 且未返回。
2. 编辑器中保留未发送草稿 `DRAFT_KEEP`。
3. 按 `alt+g` 打开最小 Hub，`t` 进入 Transcript 页。
4. `Esc` 返回 Hub，再 `Esc` 关闭。
5. 原 Task 继续运行并在关闭后结束一次；草稿仍在。

证据：`evidence/h5-busy-1.8.0.json`

| 断言 | 结果 |
|---|---|
| `alt+g` 在 busy 时可打开 overlay | 通过 |
| 父任务未取消、未重启 | 通过 |
| Task 结束后恰好一次 `agent_end` | 通过 |
| 原草稿恢复 | 通过 |
| 公开 API | `pi.registerShortcut` + `ctx.ui.custom` |

`ctrl+g` 被 Pi 外部编辑器占用，已改用 `alt+g`；未使用私有 API。

## H5-B：运行中已提交内容

首轮切片：

- 子会话 faux provider 先发出 `read` 工具调用，再慢速输出。
- 父任务仍在运行时，Transcript 页读取 child session JSONL，`HAS_READ=true`；证明已提交工具记录在终态前可见。
- 关闭 overlay 后父任务继续到终态，不重复执行。

关键实测（阻塞 H6 设计）：运行中 run.json 已有 `runId/attemptId` 和 `state=running`，但 `sessionPath=no`；原生 child session 文件已存在，却没有绑定到精确 Attempt。因此“最新 session 文件”无法安全替代 exact ref，H6 必须先建立 §7.4 的 observation binding，或证明 terminal 前有公开接缝。

未完成：

- A→B resume/follow-up 同一原生 Session 的精确边界与 A 不串 B。
- 同分支追加保持 ref/scroll，兄弟分支延迟事件清屏。
- detached 首次/reattach、断线、父进程重启后按精确 ref 恢复。
- `message_end` 与持久化提交先后、未提交 delta 的 partial 标记。
- 60s+ 长时间观察、240 records/2MiB 预算与性能。

因此 H5 未通过，H6–H9 继续 blocked。

## 复测

```bash
PI_TOOL_UI_PTY_DIR=<pi-tool-ui>/tests/pty \
PI_EXPECT_VERSION=1.8.0 \
PI_SUBAGENTS_PTY_EVIDENCE_DIR=/tmp/h5-evidence \
uv run --with pyte python tests/pty/h5-busy.py
```

## 已知限制

- Transcript 页按“最新 child session 文件”读取，尚未绑定 `{runId, attemptId}`；这是 H6 必须替换的探针实现。
- 未证明原生 JSONL 的 attempt 边界；不能把整个 Session 当作某个 Attempt。
- 未采集 provider token delta、工具 stdout 增量或鼠标能力。
