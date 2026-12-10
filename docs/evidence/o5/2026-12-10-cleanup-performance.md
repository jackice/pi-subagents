# O5 去重、生命周期与性能证据

日期：2026-12-10
计划：`dotfiles/docs/pi-subagents/pi-subagents-ui-refinement-plan-v1.0.md` §7（O5）
范围：Q26–Q27。O6 人工视觉与完整发布门禁仍待完成。

## 实现

- 新增 `src/ui/control-intent.ts`：`DashboardControlIntent/Receipt` 从旧 dashboard 移出；Hub/index 不再依赖旧 renderer 文件。
- 旧 `dashboard.ts` 已删除；其 U10/U18 断言迁移到 Hub 尺寸/焦点、Observer 生命周期和 UI 架构门禁；`showInspector` 仍保留为诊断消费者。
- Hub 快照按事件失效：Runs/group 只在 render 首次调用 host，render 之间复用；订阅/手刷统一失效。
- 关闭时释放订阅与 transcript reader；静态观察无 idle timer；事件 burst 经 100ms 合并。
- 未新增 pi-tui、pi-ui 深 import、手拼通用边框或第二套状态映射。
- `detail.ts`/`inspector.ts` 仍被 `ui-conformance-h0`、`inspector-ui`、`ui-h2/h3` 等测试消费，不删除诊断入口。

## 验收

| ID | 测试/证据 |
|---|---|
| Q26 | `[O5-Q26]` ×3：pi-ui root only、生产无旧 renderer、无手拼边框/重复状态映射 |
| Q27 | `[O5-Q27]` ×3：render 无 FS import、快照不重复调用、close 释放订阅/reader |
| 性能 | `bun scripts/perf-hub.mjs`：Runs P50 0.224/P95 0.405ms；Transcript P50 0.186/P95 0.238ms |
| 既有约束 | HUD 单 timer、task card、旧 dashboard 生产禁用门禁继续通过 |

## 验证结果

```bash
bun run typecheck   # 通过
bun run build       # 通过
PI_SUBAGENTS_TEST_HOOKS=1 node --test tests/unit/*.test.ts tests/integration/*.test.ts
```

- `tests 583 / pass 583 / fail 0 / skipped 0`
- 新增 O5 测试 6 个，全部通过。
- 性能与 O0/O4 基线同量级，远低于 16ms 预算。

## 限制

- 旧 `dashboard.ts`/`inspector.ts` 仍有测试消费者，按计划未删除；生产入口门禁保持。
- 未做真实长运行 heap/RSS 与 100 次 open/close 压测；O6 Q27/Q28 继续。
- 事件公平性与终态即时刷新复用现有 Hub/observer 测试，未新增独立 burst PTY。
