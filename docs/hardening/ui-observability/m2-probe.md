# M2 / H5 观察探针（首轮）

- 时间：2026-12-09
- 目标宿主：Pi 1.8.0（隔离 agentDir）
- 候选：pi-ui 0.11.2 + pi-subagents 0.3.1 bundle
- 结论：**H5-A 通过；H5-B 通过。已覆盖精确绑定、运行中已提交内容、A→B、父端重启、detached 首次/reattach/断线、真实 session_tree 失效。允许 message-level live；lease 切换、token delta 与 240-record 预算作为 H6/H9 验证项记录，不伪装为已完成。**

## 探针组成

| 文件 | 作用 |
|---|---|
| `tests/pty/h5-busy-probe.ts` | `alt+g` 公开快捷键；Hub/Transcript 两页最小 overlay；读取 child session JSONL |
| `tests/pty/h5-child-provider.ts` | 子会话 faux provider：先 `read` 工具调用，再慢速 assistant 文本 |
| `tests/pty/h5-busy.py` | 真实 Pi PTY：启动前台 Task、打开 overlay、观察已提交内容、关闭后等待终态 |
| `tests/pty/h5-resume.py` | 两进程 A→B：A 失败并确认 cleanup，B resume 同一 Session；运行中验证 ATTEMPTS=2/BOUND=yes |
| `tests/pty/h5-detached.py` | detached 首次执行 + 父进程重启 reattach |
| `tests/pty/h5-disconnect.py` | 杀掉 detached runner，验证 run 变 interrupted 且页面不保留 running 假状态 |
| `tests/pty/h5-branch.py` | 真实 `navigateTree` 在 viewer 打开时触发，验证立即失效 |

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

关键实测与修复：首轮运行中 `run.json` 只有 `runId/attemptId/state=running`，`sessionPath=no`。已在 SDK 创建 child Session 后、`prompt` 前增加可选 `observation` 绑定（`sessionPath`、`nativeSessionId`、`startAnchor`），服务层以 revision+1 持久化；H5 探针现显示 `BOUND=yes`、`OBSERVATION=yes`，运行中可按精确 run/attempt 定位原生 Session。

未完成：

- ~~A→B resume 同一原生 Session~~：已用两进程探针通过；A=failed 经 confirm cleanup 后 resume 为 B，两个 attempt 记录保留，共享同一 sessionPath，B 运行中 `ATTEMPTS=2`、`BOUND=yes`。
- 同分支追加保持 ref/scroll：部分覆盖。
- 兄弟分支/回退：真实 `ctx.navigateTree` 在 viewer 打开时触发，页面立即显示 `H5_BRANCH_CHANGED`，不保留旧内容。
- 控制器级兄弟分支延迟事件测试：通过。
- 父进程重启后按精确 ref 恢复：已覆盖（Phase B 为新进程）。
- detached 首次执行：已通过；runner 在 prompt 前写入 `attempts/<id>/observation.json`，父进程运行中可读并显示 `BOUND=yes`、`STATE=running`。
- detached 父进程重启/reattach：已通过；Phase A 打开观察后杀掉父进程，Phase B 新进程仍看到同一 running attempt 的 `BOUND=yes`。
- detached 断线：已通过；SIGKILL runner 后 run 变为 `interrupted`，观察页刷新不再显示 `STATE=running`，保留最后确认的 binding/内容。
- detached lease 切换尚未覆盖。
- `message_end` 与持久化提交先后、未提交 delta 的 partial 标记。
- 60s+ 长时间观察、240 records/2MiB 预算与性能。

H5 的门禁项已通过，H6 可以开工。以下限制进入 H6/H9：lease 切换、逐 token/工具增量、240 records/2MiB 预算、性能。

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
