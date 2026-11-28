# P0-C 前台 / Detached / Pack 最小对比

- 日期：2026-11-28
- 环境：Pi 1.6.1（`/Users/jackice/.bun/bin/pi`）、Node v25.9.0、Darwin arm64
- 证据：`foreground-detached-pack-2026-11-28.txt`
- 探针：`probes/p0-c/`
- 结论：**P0-03 仅完成最小切片，status = running；不得标记 passed。** P0-04 未开始。

## 1. 已验证

同一 `executeAttempt`（`probes/p0-c/executor.mjs`）在三种启动方式下执行同一 fixture：

| 路径 | finalText | toolResult | eventTypes | usage | 结果 |
|---|---|---|---|---|---|
| foreground（父进程内） | `P0C_DONE` | `P0C_FIXTURE_CONTENT` | `tool_execution_start,end` | 完全一致 | PASS |
| detached（Node 子进程） | `P0C_DONE` | `P0C_FIXTURE_CONTENT` | 同上 | 完全一致 | PASS |
| packed detached（`npm pack` 后解包） | `P0C_DONE` | `P0C_FIXTURE_CONTENT` | 同上 | 完全一致 | PASS |

- 三条路径独立 PID：foreground 在父进程，detached/packed 分别是子进程。
- detached 与 packed 在创建 session 前写 ready 文件；父进程读取 `{type:'ready',pid,at}`。
- `npm pack` 产物 1714 bytes，文件清单：`executor.mjs`、`runner.mjs`、`package.json`。
- 隔离 `agentDir/auth.json` 在三条路径均为 `{}`（0600 风格），没有复制用户凭据。
- 采样 RSS：detached 138.8 MiB、packed 140.2 MiB（父进程 `ps` 采样，非预算结论）。
- 前后台结束均 `exit=0`；无子进程残留（父进程等待 exit）。

## 2. 未验证 / 限制

- packed 运行时通过 symlink 指向已安装 Pi 1.6.1 `node_modules`，**不是干净安装**；peer 依赖安装、lockfile、包完整性仍待 P6-03。
- 子进程入口是 `node runner.mjs`，不是 Pi 可执行文件或已验证 runtime executable；argv 只传 manifest 路径，但缺少真实身份/claim/lease。
- 未实现或验证 UDS、admission/claim、进程组、PID+start identity、父崩溃、reconnect、cleanup；这些属于 P0-04。
- 未在 executor 中加入 abort、compaction、真实 provider、Gate；P0-03 的 pass 标准尚未满足。
- RSS 数值很高（约 140 MiB/runner），P0-F 必须冻结预算；当前不把该数值当验收结论。
- faux provider 不含真实认证/HTTP；真实 provider 的 abort、retry、usage 未验。

## 3. 后续

1. P0-04：admission/claim/identity、UDS、父 SIGKILL、runner SIGKILL、launch gap、reconnect。
2. P0-03：加入 pack 干净安装/peer 解析、真实 Pi 入口、abort/compaction 对比。
3. 只有两条物理后端均通过功能/安全/恢复后，才进入 P0-F 选型。
