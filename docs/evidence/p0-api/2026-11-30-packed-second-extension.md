# P0-07 packed second extension

- 日期：2026-11-30
- 状态：**PASS（hello/listAgents）**

## 环境

- 第二扩展 `p0-api-second-extension-0.0.0.tgz`；
- clean app 安装 tarball + `@earendil-works/pi-coding-agent@1.6.1` + `pi-ai@1.6.1` + typebox；
- Pi 1.6.1 executable；
- 显式加载：
  - `bundle/index.js`（产品 facade）；
  - `node_modules/p0-api-second-extension/index.js`（packed 第二扩展）。

## 结果

第二扩展通过 `pi.events` 发送：

```text
jackice:subagents:v1:request {method:"hello"}
jackice:subagents:v1:request {method:"listAgents", epoch}
```

收到：

- `hello.ok=true`；
- `hello.result.methods` 包含全部 13 个方法；
- `listAgents.ok=true`；
- `listAgents.result=[]`（临时 agentDir 无角色）；
- 140 KiB 请求返回 `PAYLOAD_TOO_LARGE`；
- 同一 `requestId` 的两次 `spawn` 返回同一个 runId，未创建第二个 run。
- `wait/resume/followUp/reattach` 对缺失 run 均返回 `RUN_NOT_FOUND`；
- packed `spawn` → `wait` → `followUp` → `wait` 成功，终态 `succeeded`。

原始：`packed-second-extension-2026-11-30.json`。

## 说明

Pi 进程因临时 agentDir 无 openai-codex API key 以 exit 1 结束；facade 请求/回复在 session_start 已完成，不影响本切片结论。

## 未完成

- `wait/resume/followUp/reattach` 的 packed 调用；
- 128 KiB/重复 request 的跨扩展集成；
- 资源/listener 清理。


## Evidence history

早期 packed 证据曾被后续运行覆盖。以下提交保留对应原始 JSON：

- `64e1c67`：spawn→wait→followUp→wait；
- `c040936`：missing wait/resume/followUp/reattach → RUN_NOT_FOUND；
- `175d58e`：spawnMany；
- `cafb7c3`：reuse / steer。

当前工作树里的 `packed-second-extension-2026-11-30.json` 只对应最后一次运行，不应单独作为全部方法的证据。
