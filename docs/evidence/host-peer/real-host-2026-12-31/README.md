# 真实宿主与多进程验收（2026-12-31）

授权真实模型：`openai-codex/gpt-6-luna`（低 thinking）。所有真实宿主运行都使用隔离的临时 `HOME` / `PI_CODING_AGENT_DIR`、隔离 tarball 安装、临时 Git 工作区；没有改动用户 `~/.pi` 配置。`openai-codex` 请求经本机代理 `127.0.0.1:7897`。

候选 tarball：`jackice-pi-subagents-0.3.18.tgz`，SHA-256 `d61a53276ead2514373380fcef1dd564b2c54acf188da6cb778fb71ad0b7f683`（本地候选，未发布）。源码基线 `a99983e` 加本次工作区验收修复。

## 1. 真实宿主矩阵

| 宿主 | 场景 | 结果 | 证据 |
|---|---|---|---|
| Pi 1.12.0（macOS arm64） | 模型烟雾；`task` 前台读取真实文件；`task` 后台 detached + 真实 UDS + 真实模型完成；detached `hostBinding.piVersion=1.12.0`；进程/槽位/lease 清理 | PASS | `host-1.12.0.json` |
| Pi 1.6.1（锁定的 devDependency） | 同上（模型烟雾、前台、后台 detached，`hostBinding.piVersion=1.6.1`） | PASS | `host-1.6.1.json` |
| Pi 1.12.0 + tmux 3.8a（120×30 PTY） | 真实 TUI 中 `task` 前台调用；Task Card 显示 `succeeded`、`worker`、`openai-codex/gpt-6-luna · low`；真实 run 落盘 `succeeded/confirmed` | PASS | `tmux-1.12.0.json` |
| Pi 1.12.0 父进程被 SIGKILL | 子进程 detached runner 继续运行；新 Pi 进程重连同一 session 并取消精确 attempt；run=`cancelled/cleanup confirmed`；runner 退出；capacity slots=0；active claims=[]；lease 已清理 | PASS | `cancel-restart-1.12.0.json` |
| Pi 1.12.0 父进程被 SIGKILL（后台自然完成） | runner 完成并写 result；新 Pi 进程重启后 `status` 采纳结果：`succeeded`、输出 `SLEPT_DONE`、`cleanup confirmed`；capacity slots=0；active claims=[]；lease 已清理 | PASS | `background-restart-1.12.0.json` |

## 2. 真实多进程 barrier

独立子进程通过 IPC 同步 barrier 并发调用真实 Store/Workspace 文件事务：

| 场景 | 结果 |
|---|---|
| 两进程并发 `OwnerStore.open` | 仅一进程获得控制 token；另一进程 `created=false` 且无 token |
| `OwnerStore.acquire` lost-ACK 跨进程重放 | 同 generation=2；重放 token 鉴权成功；旧 token 失效；release 后历史 acquire 重放返回 `OWNER_RELEASED` |
| 两进程并发 `AdmissionStore.commitWithQuota`（limit=1） | 1 个提交成功，1 个 `QUEUE_FULL`，持久 admission=1 |
| 两进程并发 `ManagedWorkspaces.acquireAccess`（write） | 1 个成功，1 个 `CLAIM_CONFLICT`；release 后 active claim=0 |

证据：`multiprocess.txt`。

## 3. 本轮验收发现并修复的真实边界缺陷

1. **控制器崩溃后终态恢复不释放资源**：新 Pi 重启采纳终态后，`SubagentService.restore` 未回收遗留的容量槽、活动 workspace claim 与 stale controller lease。修复：终态 restore 统一恢复 claim、释放/标记容量槽并清理 stale lease。回归：`[RR-12]`。
2. **reattach 正常结算未释放 controller lease**：`reattachDetachedRun` handle result 的 `finally` 缺少 `leases.release`。修复：补 release。回归：`[T17]`。
3. **workspace 事务竞争暴露瞬时 `LOCK_HELD`**：`ManagedWorkspaces` 使用一次性 `withRuntimeLock`，真实多进程竞争会让合法竞争者直接失败。修复：短事务改 `withRuntimeLockRetry`；并发 claim 返回确定性 `CLAIM_CONFLICT`。

## 4. 验证边界

- 已执行：`npm run typecheck`、`npm test`（693 pass / 0 fail）、最终候选 tarball 的真实 Pi 1.6.1/1.12.0、tmux、真实模型、父进程 SIGKILL 后重连取消/完成、真实多进程 barrier。
- 未执行：Ghostty GUI 图形终端自动化与视觉确认；Linux 实机；发布到 npm/GitHub；真实长时小时级运行。
