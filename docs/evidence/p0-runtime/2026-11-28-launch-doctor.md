# Launch doctor 核实流程

- 日期：2026-11-28
- 代码：`src/runtime/doctor.ts`、`src/runner/doctor-main.ts`
- 测试：`tests/unit/doctor.test.ts`、`tests/integration/launch-gap-event-journal.test.ts`
- 证据：`launch-doctor-tests-2026-11-28.txt`
- 结论：doctor 只读核实，不自动 relaunch / 不杀进程 / 不改 launch 状态。

## 1. 输入

`doctorLaunch({ launchDir, identityPath?, resultPath?, eventsPath?, readStart? })` 读取：

- `launch.json` intent；
- `claim.json` pid/start/nonce；
- `identity.json`（可选）；
- `result.json`（可选）；
- `events.jsonl` 事件条数。

`readStart` 可注入；CLI 默认用 `ps -o lstart= -p <pid>`。

## 2. 状态与动作

| 状态 | 条件 | 动作 |
|---|---|---|
| `missing` | 无 intent | 记录请求，重新授权 fresh launch |
| `pending` | intent 无 claim | 不 relaunch；查 nonce/进程/handshake；无证据则登记 unknown 并保留冲突锁 |
| `claimed` | claim + alive + start 匹配，未 ready | 等 ready handshake；禁止第二次 launch |
| `ready` | claim + alive + start 匹配 + launch ready | 使用认证 endpoint；禁止第二次 launch |
| `terminal` | 上述且 result 存在 | 读取已提交结果与 cleanup；不 relaunch |
| `interrupted` | claim pid 不存活 | 检查 result/transcript/后代/工作区；不报告成功、不自动 relaunch |
| `unknown` | start identity 不匹配（PID reuse） | 不向 pid 发信号；人工核对 endpoint/nonce/identity；保留冲突锁 |

所有状态 `safeToRelaunch=false`；doctor 不授权重启。

## 3. CLI

```bash
node src/runner/doctor-main.ts <launchDir> [identity.json] [result.json] [events.jsonl]
```

输出 JSON report，退出 0；不修改文件。

## 4. 实测

- intent 无 claim → `pending`，动作明确“do not relaunch”。
- claim + alive + start 匹配 → `claimed`。
- markReady → `ready`。
- result 写入 → `terminal`，eventCount 正确。
- pid 不在 → `interrupted`。
- start identity 不匹配 → `unknown`。
- 真实 launch gap 集成：ready 后 doctor=ready；SIGKILL 后 doctor=interrupted；重复 spawn exit 3。

测试总计：**35/35 pass**。

## 5. 未完成

- doctor 只核实，不执行清理/接管；仍需用户确认 cleanup。
- 无跨 host/网络文件系统支持。
- 无 PID reuse kill proof、TERM/KILL 后代、launch unknown 自动处置。
- PTY 未增加 doctor 快捷键/命令；当前 CLI/函数可用。

## 6. PTY 接入

- `F7` 打开 doctor overlay；Esc 关闭。
- `F8` 在 doctor 后进入用户确认；只有 `pending/interrupted/unknown` 可清理，`cleaned`/`ready`/`terminal` 拒绝。
- 确认后写 `cleanup.json`、停止 stream/client/runtime、释放 lease、清理 runner。
- `F9` 用户确认后 epoch+1 takeover，重建 UDS client/event stream，`rebindExecutor` 把后续 stop/steer 路由到新 controller。
- 实测：`governance-cleanup-120x40-2026-11-28.txt`、`governance-takeover-120x40-2026-11-28.txt`。
