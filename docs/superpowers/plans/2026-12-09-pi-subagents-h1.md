# pi-subagents H1 实施计划

> OMP 原生执行层按以下任务执行。验收依据为 `dotfiles/docs/pi-subagents/pi-subagents-ui-conformance-plan-v1.1.md` §4 与 U01–U06，H0 准入证据见 `docs/hardening/ui-conformance/baseline.md`。

**目标：** 精确 attempt 的业务读取和突变不得越过当前分支、会话或活跃 controller；Dashboard 的确认不受排序影响，收据只反映已验证的状态；业务视图从同一已授权快照派生分组和指标。

**边界：** 不改 Facade v2 公共字段、存储 schema、runner 协议版本或模型参数；不引入新调度/总线；不做 H2 布局、H3 实时事件刷新或发布安装。保留明确的 `inspect --launch` 运维入口，不允许普通 Inspector 落回全局 launch。

| 执行归属 | 文件边界 | 首次验收 |
|---|---|---|
| 主会话 | `index.ts`、`src/api/facade-v2.ts`、`src/integration/attempt-access.ts`、`src/integration/inspect-command.ts`、`src/integration/subagent-tool.ts`、`src/ui/inspector.ts` 及入口用例 | U02/U03：共享精确读取、scope fence、读写授权与操作接线 |
| 控制切片 | `src/runtime/subagent-service.ts`、现有 backend/transport、`src/integration/attempt-control.ts`、收据测试 | U02/U03：同一命令 ID，已知拒绝/已受理/已送达/未知，错误 ACK 与重放不得再派发 |
| Dashboard 切片 | `src/ui/dashboard.ts` 及其测试 | U01/U03：固定 ref、分支 epoch、重排/过滤/消失、关闭后无渲染 |
| 投影切片 | `src/ui/projection.ts`、`src/ui/tool-card.ts`、`src/ui/hud.ts` 与投影测试 | U04–U06：准入顺序、冲突/缺失/复用、新旧尝试分离、不可观测指标 |

- [x] 确认已有 H0 RED，补齐身份与 ACK 边界失败测试。
- [x] 共享精确读取：按目标快照本身授权；缺身份拒绝；CLI 解析并固定 ref；历史、状态、仪表盘只列可见快照。
- [x] U01–U03：同步校验当前 scope 后精确派发；命令日志先于副作用且只有实际关联 ACK 才送达；保留外部返回形状并定向验证现有调用方。
- [x] U04–U06：组合入口缓存授权准入数据，纯投影按准入索引与可信 lineage 分组；Card 只从自身详情读取。
- [x] 先跑 `bun run typecheck` 和各切片对应的 unit/integration test 文件，再跑 H0 已有 H1 子断言；用真实 Pi 隔离 PTY 验证 Dashboard/Inspector。整理范围、差异与实际证据供独立审阅。不进入 H2，直到 U01–U06 关闭。
