# P3 复审修复

- 日期：2026-12-01
- 状态：部分修复，P3-03/P3-04 仍阻塞

## 已修

- P3-01：reattach 的 socket 缺失、status 不可达、identity mismatch 归为 `unknown`；启动恢复不再把 unknown 写成 `interrupted`。
- P3-02：
  - `abort()` 拒绝不再让 `cancel` 逃逸；
  - deadline 触发时释放执行槽；
  - starting 阶段 cancel 也挂 deadline；
  - 新增 abort 拒绝/槽位释放测试。
- P3-04：trim tombstone 保留原 state/result，不再伪造成 completed。
- P3-03：detached-runner 与 session-runner 共用 `createCommandOnce`，统一 accepted/unknown/reconcile/payload 冲突与 in-flight 去重。
- `/subagents history` 非法参数返回 HISTORY_USAGE，不再抛异常。

## 仍未修

- P3-03：resume 未保持 runId；resume 未强制 cleanup confirmed。
- P3-04：RunStore/AgentRun 无 owner/session/branch，history/HUD 无法按分支隔离。
- G3 残余：lease lock 写入顺序、PID reuse identity 校验、生产 reattach 未订阅 snapshot/gap。

## 测试

- 156/156 pass。
