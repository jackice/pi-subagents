# 独立复查：resolvedDigest / 前台 partial（2026-12-03）

Reviewer：`ResolvedDigestReview`（read-only），范围 `8017a53..dec2ef6` 增量。

## 结论

- P1：无。
- P2：`resolvedDigest` 只记录 agent 定义原值与 skill 名称，未覆盖解析后的
  instructions/skill 正文/context，以及 effective model/thinking。
- P3：digest 测试只比较重放相等，无法发现上述覆盖缺口。

已检查干净：测试 hook 双重门禁、早期 admitted partial 不映射 success、`waitFor`
的 unavailable/cancel/listener 清理、旧 admission 兼容。

## 修复（05e26d6）

- `resolvedDigest` 增加 `instructions`、`skillInstructions`、`optionalSkillInstructions`、
  `contextInstructions`、`inheritedSkills` 的 SHA-256，以及 `allowedModels`、
  `systemPromptMode`、`context`。
- `subagent-tool` 用 `resolveModelForDetached` / `resolveThinkingForDetached` 传入 effective
  model/thinking。
- `[T03] resolvedDigest covers resolved instructions and effective model` 断言内容与模型变化
  会改变 digest。

修复后全量：327/327（Node 25 与 Node 22）。
