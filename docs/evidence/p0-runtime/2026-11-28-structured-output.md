# Structured output

- 日期：2026-11-28
- 范围：`outputSchema` + 最终 JSON 校验
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| 输入 | `subagent({ action:"run", outputSchema })`；parallel task 也支持 |
| 输出要求 | 最终 assistant 文本必须是严格 JSON |
| 校验 | TypeBox `Value.Check` 对 JSON 解析结果校验 |
| 成功 | `run.structured` 保存解析对象，随工具结果返回 |
| 失败 | JSON 解析失败或 schema 不匹配 → run `failed`，保留原始 output |
| detached | outputSchema 写入 manifest，子进程执行同一校验 |
| reuse | 复制源 run 的 `structured/outputSchema`，不重新执行 |
| 持久化 | structured/outputSchema 写入 run 快照 |

## 验证

| 检查 | 结果 |
|---|---|
| 合法 JSON + schema | PASS，`structured={answer:42}` |
| 非 JSON | PASS，`error=structured output is not valid JSON` |
| schema 不匹配 | PASS，`error=structured output does not match schema` |
| detached structured | PASS，`structured={answer:7}` |
| 工具透传 | PASS |
| 全量测试 | **100/100 pass** |
| 生产包 | 34.8 KB；`subagent tool: active` |

证据：

- `structured-output-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-structured-output-install-pty.json`

## 限制

- 只接受严格 JSON；不支持代码围栏、多段文本或修复。
- outputSchema 是 JSON Schema 对象，不做 schema 编译缓存。
- 错误信息不包含输出正文，避免泄漏。
- 不实现 provider 原生 structured output/tool schema 强制。
