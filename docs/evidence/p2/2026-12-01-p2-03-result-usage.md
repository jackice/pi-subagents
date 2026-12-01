# P2-03 result / usage / terminal commit

- 日期：2026-12-01
- 状态：证据汇总，待复审

## 已有

- `BackendResult` 产出 output/structured/usage/sessionPath；
- `SubagentService.terminal` 单次 resolve，exactly-one terminal；
- `RunStore`：
  - 原子 temp+fsync+rename；
  - detached result adoption；
  - corrupt snapshot 不阻塞 live；
- usage：
  - 真实 SDK usage；
  - detached 缺 usage 时 completeness=partial；
  - 未知时 unknown；
- structured output schema 校验。

## 测试

- sdk-backend structured output；
- subagent-service terminal/usage；
- run-store persist/adopt；
- 145/145 pass。

## 新增

- `onPersist` 在 terminal resolve 前执行；
- 持久化失败时 run 改为 `failed`，error=`persist failed: ...`；
- `tests/unit/subagent-service.test.ts` 覆盖。

## 复审修复

- `onPersist` 已接入 `index.ts` 的生产 `SubagentService`；
- `RunStore.adoptDetachedResults` 的 cancelled 误判仍待 P3 收口。

## 剩余

- semantic events 与 terminal commit 的 P2 专用断言；
- P2 reviewer。
