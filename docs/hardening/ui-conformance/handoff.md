# H4 Review Handoff

## 目标

审查 pi-subagents UI 一致性 H4 发布门禁与最终代码，判断是否达到 `installEligible`；只读，不改文件、不运行安装。

## 范围

- `scripts/verify-release.mjs`、`scripts/verify-release.d.mts`
- `docs/hardening/ui-conformance/acceptance.json`
- `tests/unit/ui-gate.test.ts`
- `package.json`、`bun.lock`（pi-ui `^0.11.1`）
- `src/ui/inspector.ts`（换行视口缓存）、`src/ui/hud-widget.ts`（epoch 单挂载 + 100ms 事件合并）
- `docs/hardening/ui-conformance/{h1,h2,h3,performance,migration-rollback}.md`、`evidence/`、`screens/`、`release-report.json`
- 未提交工作树（H4 改动尚未 commit）。

## 依据

- `dotfiles/docs/pi-subagents/pi-subagents-ui-conformance-plan-v1.1.md` §7（U01–U22）、§8–§9。
- H0 基线 `docs/hardening/ui-conformance/baseline.md`。

## 实现摘要

- 门禁由静态清单驱动：精确测试名、人工证据、候选 tarball SHA-256、平台/阶段；缺失、skip、重复执行、失败、过期证据、候选哈希不符都 fail closed。
- 完整模式 `--full` 拒绝 `--skip-tests`/`--skip-pack`，不重新 pack，并要求干净工作树。
- 报告区分 `automated.pass`、`manual.pending`、`installEligible`、postinstall `releasePass`。
- pi-ui 升级到 0.11.1；新增 U21 反向测试 5 条。
- Inspector 增加换行视口缓存；HUD 控制器按 epoch 单次挂载、事件 100ms 合并、活动时单 1s 计时器。

## 验证证据

- `bun run typecheck`：退出 0。
- `bun run test`：468 通过，0 失败。
- `node scripts/verify-release.mjs --require-mandatory --full --report docs/hardening/ui-conformance/release-report.json`：自动门禁 0 失败、候选哈希匹配；`installEligible=false` 仅因 `U20.ghostty-visual` 缺 GUI 截图与 `U22.postinstall` 未执行。
- 真实 Pi 1.8.0：5 尺寸 task 屏幕、64/80/120/240 宽度 Dashboard、64/120/240 Inspector、100×34 HUD；pad 8 组合与 HTML 导出 PASS。
- 性能三轮：Card P95 ≤0.004ms，Inspector P95 ≤0.011ms（H0 基线 0.005125 / 0.094333）。

## 已知未完成

- Ghostty 真实窗口截图与中文 IME 候选检查：PENDING（需用户 GUI 会话）。
- 生产安装与安装后 smoke：PENDING，需用户授权。
- 候选 tarball 将在评审修复后重新打包并更新哈希；当前 `release-report.json` 的候选哈希随后会变化。

## 期望输出

1. 规格审查：逐 Uxx 对照 §7.1，列出未覆盖或错误映射。
2. 质量审查：身份/权限、生命周期/泄漏、Unicode、错误 fallback、兼容、测试是否可被轻易绕过。
3. 只报阻断级问题（含 `file:line`）与明确 PASS/FAIL；不要复述实现。
