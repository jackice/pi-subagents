# O3 观察正确性证据

日期：2026-12-10
计划：`dotfiles/docs/pi-subagents/pi-subagents-ui-refinement-plan-v1.0.md` §6
范围：Q14–Q19 已实现并验证；Q20 真实 busy host 尚未运行（见限制）。

## 实现

- Reader 边界三态：`startAnchor` undefined=未知；null 只有 `genesis:true` 且 header 匹配才可读；string 为可信前置 leaf。未知默认 `unavailable`。
- 精确路径：从 `endAnchor`/`currentAnchor` 沿 parentId 逆向到 start；断链、环、重复 ID、header 不一致、end 不在 start 分支都拒绝 exact。
- live：SDK `message_end` 上报 `currentAnchor`；终态 success/fail/catch 都上报 `endAnchor`，terminal anchor 优先于旧 current。
- detached：`observation.json` 使用 atomic writer、串行合并、带 runId/attemptId/nonce，终态结果写入前等待落盘；读取时校验 ref/nonce/root/native/schema。
- Reader：stat 指纹（dev/ino/size/mtimeNs/ctimeNs）先于读取；O_NOFOLLOW + 打开后 fstat 身份校验；同大小替换失效；尾行不完整只提示不判损坏。
- 分页：窗口按 2→4→8→16MiB 回溯；records 240→480→500；≤500/16MiB，到上限显式提示 `oldest reachable`。
- Observer：先订阅后首次 load；串行单 in-flight + dirty 补偿；gap 强制 catching-up；stop 后丢弃迟到回调。
- Hub：刷新时重新获取授权绑定；重复打开用 generation 丢弃迟到页；失权清空旧 transcript 并停止 observer。
- `subscribeAttempts([ref])` 替代全量订阅；静态观察不再订阅所有 attempts。
- 新增 `alt+s` 公开快捷键：busy 时打开 Hub，Esc 返回不取消原请求（真实 Pi 1.8.0 PTY 验证）。

## 验收

| ID | 测试 |
|---|---|
| Q14 | `[O3-Q14]` ×2、`[O3-Q14/Q15]` |
| Q15 | `[O3-Q15]` ×3、`[O3-Q15/Q19]`、`[O3-Q16]` 指纹 |
| Q16 | `[O3-Q16]` ×2、既有 H5 分支失效 |
| Q17 | `[O3-Q17/Q18]` ×2、`[O3-Q17]` gap、`[O0-D04]` |
| Q18 | `[O3-Q18]` ×3、`[O0-D08]`、既有 result/reattach 测试 |
| Q19 | `[O3-Q19]` ×2、`[O0-D05]`、`[O0-D14]` |
| Q20 | `[O3-Q20]` 真实 Pi 1.8.0 PTY：慢速 SSE busy → `alt+s` → Hub 可见 → Esc → 原请求完成 |

## 验证结果

```bash
bun run typecheck   # 通过
bun run build       # 通过
PI_SUBAGENTS_TEST_HOOKS=1 node --test tests/unit/*.test.ts tests/integration/*.test.ts
```

- `tests 570 / pass 570 / fail 0 / skipped 0`
- O0 的 4 个观察红测 `[O0-D04]`、`[O0-D05]`、`[O0-D06]`、`[O0-D14]` 全部转绿。
- 新增 O3 测试 16 个：boundary 8、observer 3、integration 5（含真实 busy PTY）。

性能（`bun scripts/perf-hub.mjs`，120×30）：Runs P50 0.225/P95 0.386ms；Transcript P50 0.190/P95 0.236ms。

## 限制

- Q20 已覆盖 busy 快捷键/overlay/返回与原请求继续；后台重连的真实 UI 补读仍由 Q28/Q29 验证。
- 取消路径的终态 anchor 由同一 success 分支的 `reportObservation` 覆盖，但未单独增加取消 PTY 断言。
- 未验证真实 reconnect gap 的 UDS 端到端 UI；既有 durable UDS 测试覆盖传输层。
- 专用 per-attempt artifact、鼠标、逐 token 未实现，按计划为可选能力。
