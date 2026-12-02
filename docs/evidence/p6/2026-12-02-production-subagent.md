# 生产 subagent 实际运行

- 日期：2026-12-02
- 生产包：`npm:@jackice/pi-subagents@0.1.0`
- 模型：`openai-codex/gpt-6-luna`
- 状态：PASS

## 第一次运行

发现迁移问题：

```text
runId ba4831a3-6e02-4b7c-af75-75152fdc13cf
state failed
output approval gate entry does not exist:
~/.local/share/pi-subagents/pi-subagents-0.0.0-p0.1/node_modules/@jackice/pi-approval-gate/index.ts
```

原因：`~/.pi/agent/subagents/settings.json` 仍指向已移除的本地旧包依赖。

## 修复

```json
{
  "approvalGateEntry": "/Users/jackice/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts"
}
```

备份：

```text
~/.pi/agent/subagents/settings.json.bak-20261202-205052
```

## 第二次运行

```text
runId 1901c08b-0e81-4965-af24-5a4f57f0642a
state succeeded
output PROD_SUBAGENT_OK
cleanup confirmed
usage: input 8252, output 10, modelRequests 1
```

worker 子代理真实执行并持久化到生产 RunStore。

## 结论

- 生产 npm 包可加载；
- worker 子代理可真实执行；
- Gate 路径迁移需明确指向当前安装的 Gate；
- 旧本地包目录仍存在但依赖已被移除，不应继续作为 Gate 路径。
