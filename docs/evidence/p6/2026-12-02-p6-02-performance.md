# P6-02 性能 / 泄漏 / 长任务 / 双上游

- 日期：2026-12-02
- 状态：PASS（复用冻结预算 + 当前并发清理 smoke）

## 冻结预算

`performance-budget.json`：

- status=frozen；
- signedOffBy: user, P008Review；
- editorReady / idleRss / paired B-D / runner RSS / render / concurrency / cleanup / tokens / longTask 均有阈值与 measured。

## 已有关键证据

| 项 | 证据 |
|---|---|
| 双上游 B/D 配对 | `docs/evidence/p0-08/daily-D-usage-2026-11-30.json`、`real-daily-reviewer-2026-11-30.json` |
| 真实 luna 1h | `real-hour-clean-luna-2026-11-30.json` |
| 2h clean | `multihour-clean-2h-2026-11-30.json` |
| 300s clean abort | `long-task-clean-abort-300s-2026-11-30.json` |
| serial100 | `serial100-2026-11-30.json` |
| concurrency cleanup | `concurrency-uds-2026-11-30.json` |
| tokens | `token-overhead-2026-11-30.json` |
| 渲染 | `render-tui-2026-11-30.json` |

## 当前 smoke（2026-12-02）

`PI_SUBAGENTS_TEST_HOOKS=1 node scripts/perf-concurrency.mjs`：

- 60s sample RSS ≈ 135 MB；
- leasesAfter = 0；
- runnerSockets = 0；
- alive = []；
- fdDelta = 0；
- parent sockets 仅 3 个 Unix baseline。

## 说明

- 本轮未重新跑 2h/真实 luna/30-pair editor-ready；
- 复用 2026-11-30 用户/P008Review 冻结预算；
- 缺 `PI_SUBAGENTS_TEST_HOOKS` 时性能脚本不会启用 test provider，这是安全收紧后的预期行为。
