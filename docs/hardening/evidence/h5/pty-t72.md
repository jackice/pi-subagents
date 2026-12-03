# H5 真实 TUI / PTY 证据（T49/T52/T60/T72 子集）

日期：2026-12-03。宿主：Pi 1.7.0（`~/.bun/bin/pi`），macOS arm64，tmux 3.8。
候选：当前 HEAD 的 `npm pack` 产物（安装于 `/tmp/h5pack/app`），不是 dev workspace import。
确定性 provider：`probes/h5/faux-task-extension.mjs`（`faux-h5/faux-1`，无网络、无付费模型）。

## 方法

`probes/h5/task-ui-tmux.sh <width> <height>`：

1. 临时 agentDir/sessionDir + 临时 Git 仓库；
2. 真实 Pi TUI（`--tui-mode regular`）加载 packed `bundle/index.js` 与 faux provider extension；
3. 输入 `Run the task tool now.`，触发脚本化的 `task.run`（2 个 `oracle` 成员）；
4. `tmux capture-pane -p` 捕获真实可见屏幕，不是组件快照。

默认只有一个 Task 卡（`renderShell:self` + 共享 state）；后台/前台由 `PI_H5_MODE` 控制。

## 结果

| 场景 | 证据 | 结果 |
|---|---|---|
| 40x12 后台 admitted | `pty/40x12-background.txt` | 单卡、紧凑行、无越界；底部状态被宿主截断 |
| 64x18 后台 admitted | `pty/64x18-background.txt` | 单卡 |
| 80x24 后台 admitted | `pty/80x24-background.txt` | 单卡；终态后 HUD 清除 |
| 120x30 后台 admitted | `pty/120x30-background.txt` | 单卡 |
| 240x60 后台 admitted | `pty/240x60-background.txt` | 单卡，宽度预算正确 |
| 80x24 后台运行中 | `pty/80x24-background-active.txt` | HUD `Subagents: 2 running` + 2 行成员；卡片仍是 admitted，不伪造 succeeded |
| 80x24 前台失败 | `pty/80x24-foreground.txt` | 单卡、错误图标、`2/2 finished · 2 failed`，不显示成功 |
| 80x24 前台 success | `pty/80x24-foreground-success.txt` | 单卡，`2/2 finished`，两成员 succeeded |
| 80x24 前台 partial | `pty/80x24-foreground-partial.txt` | 初始 `admitted` partial；终态前不显示伪 succeeded |
| packed 安装 | `/tmp/h5pack/app/node_modules/@jackice/pi-subagents` | 真实 tarball 安装后 `pi` 成功加载 |

后台成员最终状态由 runtime 权威文件确认：`runs.json` 两条均为 `succeeded`（faux 输出 `CHILD_DONE`），HUD 在终态后清除。

## 发现并修复的真实缺陷

**两个 detached runner 同时 claim 容量 token 时，第二个 runner 直接失败**：

- 现象：真实 TUI 双成员批次中一个成员 `succeeded`，另一个 `failed`，`result.json` 为
  `{"error":"runtime lock is held by another process"}`，槽停留在 `reserved`。
- 根因：`claimReservation` 使用同步 `GlobalCapacity.claim` → `withRuntimeLock`，遇到短暂的
  跨进程锁竞争立即抛 `LOCK_HELD`，没有退避。
- 修复：新增 `GlobalCapacity.claimAsync`（`withRuntimeLockAsync`，10→100ms，总 2s），
  `claimReservation` 改为异步并在 runner 中 `await`。锁竞争不再把执行判失败；token 不匹配
  仍在零模型/工具副作用前拒绝。
- 回归：`[T09] runner claim backs off while another process holds the runtime lock`
  （独立子进程持锁 300ms，claim 仍在预算内成功）。
- 复测：同一 packed TUI 探针，两成员均 `succeeded`，HUD 正常清除。

## 前台 success / partial

为验证前台 success，本轮加入**测试进程限定**的 inline provider hook：
`PI_SUBAGENTS_TEST_HOOKS=1` + `PI_SUBAGENTS_TEST_PROVIDER_MODULE` 时，`SdkRunBackend.prepareInline`
创建独立 `ModelRuntime` 并注册同一 faux provider；生产默认关闭。这样 inline child 不再因
“extension provider 不继承”失败。

同时 `runBatch` 在开始等待前立即发一次 `admitted` partial，前台卡片不再一直停在 pending。

真实 packed TUI 结果：

- `80x24-foreground-success.txt`：`✓ · 2 agents · foreground`，两成员 succeeded，`2/2 finished`；
- `80x24-foreground-partial.txt`：`? · 2 agents · foreground`，两成员 admitted，尚未终态。

## 尚未验证（不当作通过）

- 展开详情、Dashboard/Inspector 真实键盘操作、Esc/Stop/Steer 精确目标：仍待真实
  Ghostty+tmux 交互证据。
- extension 动态注册的 provider 仍不会进入生产 inline child；测试 hook 只用于确定性验收。
- 性能预算：`scripts/perf-render.mjs` 本轮结果 card p95 0.0036ms、inspector p95 0.1075ms，
  低于冻结阈值（2ms/15ms）；serial100 本轮 300s 未跑完，未重测，不据此签收长任务端点。
