# 最终签收（2026-12-04）

用户明确指令：**最终签收**。

## 交付版本

| 项 | 值 |
|---|---|
| pi-subagents | `@jackice/pi-subagents@0.1.2`（签收后 UI 统一更新） |
| tarball sha256 | `4856e69b0b3cc160a466da377ae7da355114a45ed0762d4ac2837752a80bd8c5` |
| 发布提交 | `546fb41a47c1ba3c9685307f03b3573e63d2ca75` |
| 最终 main | `8c2e66e622667b4b64caa03a216040847b279546` |
| Gate | `@jackice/pi-approval-gate@0.2.2`（提交 `56706a0`） |
| pi-ui | `0.10.1`（单一顶层副本） |
| Gate integrity | `sha512-Qgo+Thf0iOSVkPf6YjYFVqN4Uo65xg/YlwDgKjBe+RwFw0WP8H1i+yj61VrmcpdkSFU22dSP0P61lygzqn+Dpw==` |
| 生产 Pi | 1.7.0，macOS arm64 |

生产安装：

- `@jackice/pi-subagents@0.1.1`
- `@jackice/pi-approval-gate@0.2.2`
- `@jackice/pi-ui@0.9.3`（顶层）；Gate 0.2.2 依赖 `^0.10.0`，npm 在 Gate 下安装了嵌套 0.10.0

## 门禁

| 门禁 | 状态 | 证据 |
|---|---|---|
| G-H1 存储/身份/容量/锁 | pass | `release-report-final-signoff.json`；T01/T02/T03/T05/T08/T10/T64 |
| G-H2 生命周期/准入/隔离 | pass | 327 tests；T12/T18/T20/T65；真实 packed/TUI |
| G-H3 结果/SDD/Skill | pass | `sdd-drill.md`、真实模型 review、用户 Skill 自带测试 |
| G-H4 UI/PTY | pass | `pty-t72.md`、`ui-controls/summary.md`、`resize-todo/summary.md` |
| G-H5 发布/回滚/组合 | pass | `release-0.1.1.md`、`production-switch-0.1.1.md`、Gate 替换与校验 |

最终门禁：

```text
bun run verify:release -> pass:true
327 tests / 327 pass / 0 skipped / 165 mandatory
```

CI：run `47254866353`（`8c2e66e`）success。

## 其他验收

- 真实付费模型 `openai-codex/gpt-6-luna`：前台/后台+wait/review schema 通过；`real-model-2026-12-04.md`
- 2h 长任务：7211.6s，720 samples，leases=0/alive=[]；`perf/long-task-2h.json`
- Gate headless deny、父 TUI 对话框/Esc 拒绝；`production-switch-gate-0.2.1.md`
- 真实用户 SDD Skill 演练；`sdd-drill.md`

## 备份与回滚

- 最终生产快照：`/Users/jackice/.pi/agent/backups/final-signoff-20261204-111627/`
- subagents 替换前：`~/.pi/agent/backups/pi-subagents-0.1.1-pre-20261203-174225/`
- Gate 替换前：`~/.pi/agent/backups/pi-approval-gate-0.2.1-pre-20261203-180142/`
- 回滚：停止 Pi/runner → 恢复对应包目录与 `npm/package.json`、`package-lock.json` → 重启并确认 `/subagents list`、`task`、Gate 行为。

## 残余风险（不阻断签收）

1. `real-runner-lease` 曾在并行全量中偶发超时；单跑与复跑通过，根因未定位。
2. Gate 0.2.2 与 pi-subagents 0.1.1 的 pi-ui 依赖范围不同，生产出现顶层 0.9.3 + Gate 嵌套 0.10.0；
   运行正常，但后续应统一 pi-ui 版本以避免重复副本。
3. 生产 inline child 不继承 extension 动态 provider；测试 hook 仅用于验收。
4. 同 UID 本地进程不视为沙盒威胁；审查证据只覆盖 Git 可见状态。

**签收：通过。**

## 签收后维护更新（2026-12-04）

pi-ui 统一到 0.10.1；pi-subagents 0.1.2、pi-tool-ui 1.2.7、pi-sources 0.1.5、pi-prompt 0.3.1、pi-session-todo 0.1.3、pi-lsp 0.2.1。生产无嵌套 pi-ui 副本，工具快照与 TUI 复验通过。详见 `ui-unification.md`。
