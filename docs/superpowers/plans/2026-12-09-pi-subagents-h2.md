# pi-subagents H2 实施计划

> 执行依据：`dotfiles/docs/pi-subagents/pi-subagents-ui-conformance-plan-v1.1.md` §5 与 U07–U13；H0 基线见 `docs/hardening/ui-conformance/baseline.md`，H1 结论见 `h1.md`。

**目标：** Inspector、Dashboard、Task Card、HUD 四个业务视图使用同一分区详情和同一份授权快照；宽/高/ANSI/Unicode 边界不越界、不伪造状态。

**边界：** 不改 Facade v2、存储 schema、runner 协议、模型参数；不引入 Markdown 解析器或新依赖；不做 H3 实时订阅与 H4 安装发布。

| 执行归属 | 文件边界 | 首次验收 |
|---|---|---|
| 主会话 | `src/ui/detail.ts`、`src/ui/inspector.ts`、`index.ts` 调用方 | U07/U08/U09：分区详情、结果预算与精确 Inspect 提示、grapheme 折行与回退 |
| Dashboard 切片 | `src/ui/dashboard.ts` 及其测试 | U08/U10：双栏几何、高度预算、窄屏单栏、选中/滚动保持 |
| 卡片/HUD 切片 | `src/ui/tool-card.ts`、`src/ui/hud.ts` 及测试 | U11–U13：真实结果形状、宽度分层、HUD 单行降级 |

- [x] 共享详情 renderer：Task / Execution / Result / Details 分区，Usage 格式化，error 多行，结果 2000 grapheme 预览与精确 `--attempt` 提示。
- [x] Inspector：真实 90% 高度预算、0 行返回 []、grapheme 搜索/退格、ANSI 注入净化。
- [x] Dashboard：`width ≥64` 且内宽满足左≥20/右≥30 才双栏；否则单栏 Tab；顶部/底部/分隔线精确预算，0 行返回 []；组标题不可选。
- [x] Task Card：goal ≤2 行、宽度分层 <40/<64/正常、批次上限 4、错误/结果有界换行。
- [x] HUD：仅当前 scope 活跃 background，失联显式 unknown/disconnected，窄屏单行。
- [x] 跑 typecheck、UI 单元测试、H0 的 U07–U13 子断言；真实 Pi 隔离 PTY 复核宽高矩阵。不进入 H3。
