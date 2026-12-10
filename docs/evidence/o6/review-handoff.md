# O6 Review Handoff

**目标**
- 只读评审 O1–O6 的模型事实、观察边界、Transcript 工具卡、Hub 交互与发布门禁是否引入 P0/P1 正确性、安全或契约问题。

**范围**
- Commits: `e4d247f` (O1), `f2c732d` (O2), `076e3cd` + `e588d94` (O3), `1604444` (O4), `4484ac1` (O5)，以及当前 O6 未提交变更。
- Files: `src/runtime/model-info.ts`, `src/runtime/sdk-backend.ts`, `src/runtime/subagent-service.ts`, `src/observation/attempt-transcript.ts`, `src/observation/transcript-observer.ts`, `src/observation/observation-file.ts`, `src/ui/transcript-tool-view.ts`, `src/ui/hub.ts`, `src/ui/agent-detail-view.ts`, `src/integration/subagent-tool.ts`, `src/storage/run-store.ts`, `index.ts`, `scripts/verify-release.mjs`, `docs/hardening/ui-conformance/acceptance.json`.
- Out of scope: 改写 Runtime/存储架构、真实人工视觉签收、历史 0.3.0 数据迁移。

**计划依据**
- `dotfiles/docs/pi-subagents/pi-subagents-ui-refinement-plan-v1.0.md` §4–§10。
- O1–O5 evidence: `docs/evidence/o1`…`o5`。
- 验收清单: `docs/hardening/ui-conformance/acceptance.json`（U01–U22 + Q01–Q30）。

**实现摘要**
- 模型：configured/resolved/observed 分来源；SDK/runner 事件、结果信封、RunStore 恢复；UI 统一 formatter。
- 观察：三态 anchor、lineage 回溯、O_NOFOLLOW/fstat 指纹、原子 observation、observer 单 in-flight、Hub 重绑定/generation。
- Transcript：公共 ToolCard + OutputBlock；32KiB/64KiB/行数上限显式；ANSI/OSC/bidi 净化。
- Hub：1/2/3 导航、来源高亮、排序/过滤、missing 不可操作、窄屏 footer、搜索/位置、快照缓存。
- 发布：Q01–Q30 manifest；候选 0.3.7/0.11.3；真实 busy PTY 与 packed candidate smoke。

**验证证据**
- `bun run typecheck`：通过。
- `bun run build`：通过。
- `node --test tests/unit/*.test.ts tests/integration/*.test.ts`：583 pass（O6 packed test 另跑通过后应 584）。
- `bun scripts/perf-hub.mjs`：Runs P50 ~0.22ms、Transcript P50 ~0.19ms。
- 已知未签收：Q29 真实 Ghostty/tmux 中文 IME 视觉、完整 installed resolver/旧包回滚、O4 entry-key 精确锚点。

**请重点检查**
- 任何能把未授权/其他 attempt 的 transcript 内容展示出来的路径。
- modelInfo/observation 是否改变 Facade/task 模型可见契约或执行终态。
- Reader 指纹/缓存/分页是否存在假 exact 或未授权文件读取。
- Hub 快照缓存是否在刷新后残留旧状态；重复打开/关闭竞态。
- 发布清单是否存在把 pending 标成 pass 的路径。
