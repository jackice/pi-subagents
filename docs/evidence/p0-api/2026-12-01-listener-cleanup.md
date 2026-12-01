# P0-07 listener / resource cleanup

- 日期：2026-12-01
- 状态：**PASS（active resources）**

## 方法

持久 Node host 连续创建 3 个 session，每个 session：

- 加载产品 bundle + hello-only 第二扩展；
- 发送 `hello`；
- `bindExtensions`；
- `session.dispose()`；
- 等待 100ms，记录 `process.getActiveResourcesInfo()`。

## 结果

| 轮次 | afterBind | afterDispose |
|---|---|---|
| 0 | CloseReq 1, Timeout 1 | `{}` |
| 1 | CloseReq 1, Timeout 1 | `{}` |
| 2 | CloseReq 1, Timeout 1 | `{}` |

每次 dispose 后无残留 active resource；重复 session 不累积。

## 限制

- 该探针记录 active resources，不直接枚举 `pi.events` listener 数量；
- 未做 subscriber 抛错后的 listener 计数。

证据：`listener-cleanup-2026-12-01.json`

## 资源/skills 审计

- 7 个核心 skill 的 SHA256 与 `docs/migration-report.md` §7 完全一致；
- `brainstorming` 文件存在；
- 核心 skill 目录未发现 LICENSE 文件（只有 pptx/frontend-design/archify 等有）；
- required/optional 语义仍按 migration-report：旧 `skills` 默认 optional，required 需用户逐项确认。

许可证缺失仍是 P0-07 资源半部分的开放项。
