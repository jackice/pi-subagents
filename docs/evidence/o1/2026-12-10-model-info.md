# O1 模型/Thinking 执行事实证据

日期：2026-12-10
计划：`dotfiles/docs/pi-subagents/pi-subagents-ui-refinement-plan-v1.0.md` §4
范围：Q04–Q10。未进入 O2–O6；O3 的 4 个红测仍按计划保留。

## 实现边界

- 新增 `src/runtime/model-info.ts`：`AttemptModelInfo`、来源合并、长度/控制字符校验、摘要/详情格式化。
- `AgentRun` / `BackendResult` / `RunInput` 增加 optional `modelInfo`；`buildRun` 写入 configured/resolved，新 attempt 不继承旧值。
- `SdkRunBackend` 在 `createAgentSession` 成功后上报真实 resolved；`message_end` 与终态从真实 assistant 消息提取 observed；结果与异常路径都保留已确认 metadata。
- detached runner：manifest 既有 model/thinkingLevel 保持 planned；runner 上报模型与 usage 事件，事件 journal 可重放，result envelope 带 merged `modelInfo`。
- `parseResultEnvelope` 显式提取 `modelInfo` 与 `observation`；畸形 optional 只丢弃，不判执行失败。
- `RunStore` 读取/复制/采纳结果时归一化 optional 字段；`adoptStoredResults` 合并 modelInfo 与 observation。
- UI：Runs/History/Task Card/Overview/Transcript 使用同一 `formatModelSummary`；Overview 展开显示 Configured/Resolved/Observed。
- 模型可见 Task receipt 文本继续使用旧字段集，`modelInfo` 只留在 UI details。

## 验收结果

| ID | 断言 | 证据 |
|---|---|---|
| Q04 | explicit/inherit/SDK setup failure；实际 model/Thinking 与 SDK 一致；无额外 provider 请求 | `[O1-Q04]` ×3，`faux.state.callCount === 1/0` |
| Q05 | detached manifest/runner 实际 model、usage、事件、result；旧 runner 无字段为 unknown | `[O1-Q05]` ×2、`[O0-D07]` |
| Q06 | run.json/result 持久化、恢复、畸形 optional、重复事件幂等 | `[O1-Q06]` ×2、`[O1-Q06/Q08]`、`[O0-D02]`、`[O0-D08]` |
| Q07 | 新 attempt 不继承旧 modelInfo；复用/历史缺字段为 unknown | `[O1-Q07]` ×2 |
| Q08 | configured/resolved/observed 区分，observed 不一致标 observed，Thinking 不猜测，无秘密 | `[O1-Q08]` ×4 |
| Q09 | Task Card/Runs/Overview/History/Transcript 模型文字，legacy unknown | `[O1-Q09]` ×5 |
| Q10 | model-facing receipt 不新增字段；Facade/SDD/reuse 既有测试无回退；无额外模型请求 | `[O1-Q10]`、全量既有 517+ 测试 |

## 验证命令与结果

```bash
bun run typecheck   # 通过
bun run build       # 通过（index/protocol-v2/detached-runner/repair-cli）
PI_SUBAGENTS_TEST_HOOKS=1 node --test tests/unit/*.test.ts tests/integration/*.test.ts
```

- `tests 545 / pass 541 / fail 4 / skipped 0`
- 4 个失败全部是 O3 红测：`[O0-D04]`、`[O0-D05]`、`[O0-D06]`、`[O0-D14]`。
- O0 的 `[O0-D01]`、`[O0-D02]`、`[O0-D07]`、`[O0-D08]` 已转绿。
- O1 新增 20 个测试：model-info 6、integration 9、UI 5。

性能复核（`bun scripts/perf-hub.mjs`，3 轮 100 采样，120×30）：

| 视图 | O0 P50/P95 | O1 三轮 P50 | O1 P95 范围 |
|---|---:|---:|---:|
| Runs | 0.226 / 0.416 | 0.240–0.252 | 0.42–0.62 |
| Transcript | 0.194 / 0.232 | 0.197–0.206 | 0.25–0.46 |

P50 变化 +3%～+6%，P95 受短进程噪声波动；仍远低于 16ms 预算，无 render FS/额外模型请求。

## 限制

- 未运行真实 busy PTY、真实安装包与人工视觉；由 Q20/Q28/Q29 覆盖。
- 未改 Facade v2 请求/响应结构、SDD reuse digest、模型路由和权限；既有契约测试通过。
- O3 的观察窗口/边界修复尚未开始，本阶段不宣称 live 观察通过。
