# 真实付费模型验收（2026-12-04）

用户明确授权：`openai-codex/gpt-6-luna`。
环境：生产 `@jackice/pi-subagents@0.1.1`、`@jackice/pi-approval-gate@0.2.1`、Pi 1.7.0，
真实 production agentDir，临时 Git 仓库/sessionDir；无 faux provider。

## 1. 模型烟雾

```bash
pi --model openai-codex/gpt-6-luna -p "Reply with exactly REAL_MODEL_SMOKE_OK"
```

结果：`REAL_MODEL_SMOKE_OK`，exit 0。

## 2. 前台单任务（oracle）

```text
task.run foreground, agent=oracle, task=Read fixture.txt and return its exact token
```

- 子运行：`state=succeeded`，`output=REAL_TOKEN_7f3a`，`cleanup=confirmed`
- 父会话：2 assistant requests；input 10,962 / output 59 / cacheRead 10,112
- 子运行 usage：2 requests；input 1,429 / output 52

## 3. 后台 + 精确 wait（oracle）

```text
task.run background -> task.wait {runId, attemptId}
```

- admission：`outcome.kind=admitted`，ref 完整
- wait：`state=succeeded`，`output=BG_TOKEN_9c1d`，`cleanup=confirmed`
- 父会话：3 assistant requests；input 10,948 / output 127 / cacheRead 20,480
- 子运行 usage：2 requests；input 1,410 / output 48

## 4. 审查 schema（reviewer）

显式要求 reviewer 返回 REVIEW_SCHEMA JSON：

- 子运行：`state=succeeded`，`verdict=pass`，`structured={verdict:'pass',summary:'fixture reviewed',findings:[]}`
- 父会话：2 requests；input 1,336 / output 91 / cacheRead 20,096
- 子运行 usage：3 requests；input 3,255 / output 287

## 5. 观察到的失败（运行时正确 fail closed）

第一次 reviewer 任务只要求“读取并返回 token”，真实模型返回普通文本而非 JSON：

- 子运行：`state=failed`，`error=structured output is not valid JSON`
- 父模型忽略工具失败并自行读取文件，不能视为审查通过

结论：真实模型可以完成前台/后台任务与显式 review JSON；审查角色必须给结构化指令，
运行时对非 JSON 结果按失败关闭处理。

## 复跑

命令与临时目录根：`/tmp/real-model-{task2,bg,review}-*`。生产 agentDir 保留了这些测试
run 记录，未自动删除历史。
