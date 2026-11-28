# Model profiles 与 modelScope

- 日期：2026-11-28
- 范围：`subagents.modelProfiles`、`subagents.modelScope`
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| model profile | agent `model: @name` 从 `modelProfiles` 展开为 `provider/model`；缺失直接报错 |
| profile 形态 | 支持字符串与 `{model:string}` |
| modelScope | `modelScope.allowedModels` 与 `modelScope.agents[id].allow` 取交集，附加到 agent |
| 执行前校验 | inherit 父模型或显式模型解析后校验 `provider/id`；越界拒绝启动 |
| detached | allowedModels 随 manifest 传入子进程 |

## 验证

| 检查 | 结果 |
|---|---|
| profile 展开 | PASS |
| per-agent allow | PASS |
| inherit 父模型越界拒绝 | PASS |
| 全量测试 | **98/98 pass** |
| 生产列表 | 7 agents，model/thinking 正常 |
| 生产包 | 34.5 KB；`subagent tool: active` |

证据：

- `model-profiles-scope-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-model-profiles-scope-install-pty.json`

## 限制

- 只实现 allow 列表；旧 `deny`/`strict`/`enforce` 语义未完整覆盖。
- 不校验 SDK 实际虚拟路由后的模型；仅校验请求模型。
- 不复制 token/auth；detached 仍从 agentDir 解析凭据。
