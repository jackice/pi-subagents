# HUD belowEditor 与窄宽降级

- 日期：2026-11-28
- 范围：`formatHudLines` + widget placement
- 结论：**120x40 belowEditor PASS；窄宽单行降级单测 PASS**

## 1. 实现

- HUD placement 从 `aboveEditor` 改为 `belowEditor`，避免与 TODO 的 aboveEditor 争夺。
- `formatHudLines(runs, width)`：`width < 48` 时只输出 `Subagents: N active`，避免窄终端多行挤压。

## 2. 验证

| 检查 | 结果 |
|---|---|
| HUD belowEditor 真实 PTY 120x40 | PASS：`Subagents:`、`integrator+running` |
| 窄宽单行单测 | PASS：20 列仅 1 行 |
| 全量测试 | **126/126 pass** |
| 生产包 | 46.7 KB，4 文件，`subagent tool: active` |

证据：`real-hud-below-2026-11-28.json`、`hud-below-tests-2026-11-28.txt`、`../p0-pack/2026-11-28-hud-below-install.md`。

## 3. 限制

- 20x40 real HUD 探针仍卡在上游启动主题错误，未拿到 `Subagents:` 证据；单测覆盖窄宽格式。
- HUD 不显示多行详情在窄宽下，符合降级预期。
