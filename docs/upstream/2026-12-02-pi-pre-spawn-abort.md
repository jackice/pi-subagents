# 上游请求：Pi pre-spawn AbortSignal 校验

- 日期：2026-12-02
- 影响：P4-02 / G4-Bash；Gate R2/R3
- 状态：已记录；按 `R2R3-DESIGN-01` 接受残余风险，不等待上游

## 问题

Pi `@earendil-works/pi-coding-agent@1.7.0` 的
`packages/coding-agent/dist/core/tools/bash.js` 中
`createLocalShellOperations().exec`：

```js
if (signal?.aborted) throw new Error("aborted");
const shellConfig = resolveShellConfig();
await fsAccess(cwd, constants.F_OK);
const child = spawn(...);
```

取消可能发生在 `await fsAccess` 与 `spawn` 之间；命令仍会启动。Gate 的
`verifyFinalBinding` 在 spawnHook 中执行，但无法拦截该 await 之后的取消。

## 最小上游修复

在 `await fsAccess(...)` 之后、`spawn` 之前再次检查：

```js
if (signal?.aborted) throw new Error("aborted");
```

同时建议 `BashSpawnContext` 暴露 `signal`，让 Gate 能在同步 spawnHook
内复核；并考虑同步 `statSync(cwd)` 或身份校验，关闭 R2 的 cwd 异步检查窗口。

## 本地状态

- 危险命令、uv guard、未解析命令替换的 spawn=0 已有证据；
- Gate loader/version/source 校验已完成；
- R2/R3 不能在本仓安全关闭，不绕过、不伪造 PASS。
