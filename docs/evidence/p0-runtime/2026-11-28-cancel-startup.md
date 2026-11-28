# 启动期取消契约

- 日期：2026-11-28
- 范围：`SubagentService` 启动握手
- 结论：**本地启动期竞态已修复**

## 1. 问题

旧实现：

1. `execute` 设置 `starting` 并 `await backend.start()`；
2. 此时 `cancel()` 无 handle，直接把 run 置为 `cancelled`；
3. `backend.start()` 迟到返回 handle；
4. 旧代码不检查已取消状态，也不向迟到 handle 发 abort；
5. 命令仍可能执行，UI 已经是 cancelled。

## 2. 新契约

- queued：取消立即终态 `cancelled`，不启动。
- starting 且无 handle：状态 `cancelling`，`cancel()` 返回“已接受”回执，不提前承诺终态。
- 迟到的 handle：立即 `abort()`，等待 result，保留 `sessionPath`，再终态 `cancelled`。
- 已交给 SDK 的取消：状态保持 `cancelling`，清理未确认时 `cleanup=unknown`。
- 不自动重试。

## 3. 验证

`tests/unit/subagent-service.test.ts`：

- 启动挂起；
- cancel 返回 `cancelling`；
- 迟到 handle 收到 abort；
- result `cancelled` + sessionPath 保留；
- 最终状态 `cancelled`。

| 检查 | 结果 |
|---|---|
| 启动期取消单测 | PASS |
| 全量测试 | **127/127 pass** |
| 生产包 | 46.8 KB，4 文件，`subagent tool: active` |

证据：`cancel-startup-tests-2026-11-28.txt`、`../p0-pack/2026-11-28-cancel-startup-install.md`。

## 4. 边界

- 未在真实付费 child 上人为制造 15s ready 延迟；单元测试覆盖状态机与迟到 handle。
- 已交给 SDK 的 Bash 仍可能启动；R2/R3 保持上游已知限制。
- 清理未确认时保留 `cleanup: unknown`，不宣称副作用未发生。
