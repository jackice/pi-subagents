# GitHub Actions 首次实跑（H5 / T62）

日期：2026-12-03。分支 `verify/h5-ci`，只保留 Ubuntu Node 22 job。

## 结果

- run：[47057283886](https://github.com/jackice/pi-subagents/actions/runs/47057283886)
- commit：`25922b138b3c899ba66a017d38be477a40e97a30`
- `bun run verify:release`：pass
- 324 tests / 319 pass / 0 fail / 5 skipped；162 mandatory 全部执行且通过
- typecheck/build/pack：exit 0；artifact `release-report-ubuntu`
- 原始报告：`ci-ubuntu.json`

5 个 skip 均为非 mandatory 的环境用例（darwin-only PTY、无可选 Gate 入口等），不影响 mandatory 判定。

## macOS job 移除原因

该账户无法调度托管 macOS runner：`macos-14` 报
`The configuration 'macos-14-arm64-us-default' is not supported`，改用 `macos-13`
后又长时间 `Waiting for a runner`。因此 CI 只保留 Ubuntu；macOS arm64 的真实进程/PTY
证据由本机执行并记录在 `pty-t72.md` / `release-report-pty.json`。

## 首次实跑发现并修复

1. 干净 checkout 下测试先于 build，T34/T40 依赖的 `bundle/` 不存在 → 调整门禁为
   typecheck → build → test → pack；失败时报告保留 TAP 尾部。
2. Node 22 会在只有 `unref()` 计时器时提前结束事件循环，导致 cancel/ detached
   观察类测试 `cancelledByParent`：
   - `SubagentService.cancel` 的 race timer 与启动期 fallback timer 改为引用计时器；
   - `detached-backend` 的结果轮询 timer 改为引用计时器。
   修复后本机 Node 22.23.5 全量 324/324 通过，Ubuntu CI 通过。
