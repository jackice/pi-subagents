# Detached runner 与 resume

- 日期：2026-11-28
- 范围：background 子会话 detached 进程、UDS 控制、session resume
- 状态：核心可用；reattach 见后续，follow-up/parallel 未实现

## 实现

| 模块 | 内容 |
|---|---|
| `src/runtime/detached-backend.ts` | 创建 run/attempt 目录、lease、launch intent、manifest；`spawn(detached:true).unref()`；等待 ready；惰性 UDS 控制；结果文件 |
| `src/runner/detached-runner.ts` | 独立进程：claim launch、持久 session、UDS `status/steer/cancel`、CommandJournal 去重、EventJournal、result.json |
| `src/runtime/sdk-backend.ts` | persistent `SessionManager`；结果记录 `sessionPath`；取消返回 `cancelled` |
| `src/integration/subagent-tool.ts` | `resume`：terminal run + `sessionPath` + 新 task，新 attempt 关联 `parentRunId` |
| `src/storage/run-store.ts` | 重启时采纳 detached `result.json`，避免已完成结果被标 interrupted |

## 验证

| 检查 | 结果 |
|---|---|
| detached 父进程启动/结果 | PASS（stub） |
| 真实 detached SDK 子会话 | PASS（faux provider） |
| detached resume | PASS，输出 `DETACHED_RESUME_DONE`，sessionPath 不变 |
| detached cancel | PASS，result error=`cancelled` |
| 父进程退出后子进程存活 | PASS（独立 parent fixture） |
| 全量测试 | **88/88 pass** |
| 生产包 | 30.0 KB，4 文件；`subagent tool: active` |

证据：

- `detached-resume-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-detached-resume-install-pty.json`

## 限制

- 父进程重启后的 reattach 由 `2026-11-28-reattach.md` 补充；无 result 且身份不匹配时标 `interrupted`。
- 无 follow-up/reuse/parallel/UI。
- detached runner 从 `agentDir/auth.json` 与 `models.json` 解析模型；自定义运行时 provider 不保证可用。
- UDS 控制复用现有 lease/CommandJournal；未做跨主机。
