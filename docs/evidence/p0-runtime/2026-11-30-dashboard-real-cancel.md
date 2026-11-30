# 真实 dashboard cancel 与主题色崩溃修复

- 日期：2026-11-30
- 真实 Pi 1.6.1 TUI，120x40
- 活跃 background run `2f4a49f3...`
- dashboard：`/subagents dashboard`
- 操作：`c` → `y` confirm
- 结果：state `cancelled`，error null，cleanup unknown
- markers：Subagents dashboard / Cancel / cancelled
- 全量测试：127/127 pass

## 修复

真实 dashboard 在活跃 `running` run 上崩溃：

```text
Error: Unknown theme color: info
```

根因：默认 dashboard 颜色把 `running/starting` 映射到 `info`，Pi 1.6.1 Theme 不提供该 token。

修复：

- 默认 `running/starting` 改为 `accent`；
- 允许颜色收窄为 `success/error/warning/muted/accent`；
- 移除 `info/text`，避免再传未知 theme token；
- 单元测试与真实 PTY cancel 均通过。

## 产物

- `bundle/index.js` SHA256 `febe148e...`
- `bundle/detached-runner.js` SHA256 `63c7ebfe...`

证据：`real-dashboard-cancel-2026-11-30.json`、`dashboard-cancel-colorfix-tests-2026-11-30.txt`。
