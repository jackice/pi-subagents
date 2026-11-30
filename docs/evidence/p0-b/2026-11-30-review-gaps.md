# P0-02 reviewer gaps

- 日期：2026-11-30
- 状态：三项补充证据已落地，P0-02 仍 running

## 1. pre-dispatch 全入口

`probes/p0-b/predispatch-nested.mjs`：

- 直接 `write` 与 `ctx.executeTool('write')` 两次调用都进入公开 `tool_call` hook；
- 嵌套调用 `toolCallId=<parent>/1`，`parentToolCallId=<parent>`；
- 两次均返回 `block:true`，canary 文件不存在；
- `tool_execution_start/end` 仍会为该调用发出，但实际副作用为 0；
- 顺序：父工具 start → 嵌套 write start/end → 父工具 end → 直接 write start/end。

限制：当前 v1 只允许静态注册工具；未启用 MCP、codemode、host exec、动态注册。`ctx.executeTool` 已覆盖嵌套路径。

证据：`predispatch-nested-2026-11-30.json`

## 2. 跨进程身份

`probes/p0-b/cross-process-identity.mjs`：

| 项 | 结果 |
|---|---|
| 创建 PID | 70999 |
| 打开 PID | 71007 |
| sessionId | 相同 |
| entry ids（打开前） | 7/7 相同 |
| leafId（打开前） | 相同 |
| 旧 tool result | 1，打开后仍为 1 |
| 新 turn faux calls | 1 |
| 重放 | 无 |

证据：`cross-process-identity-2026-11-30.json`

## 3. TypeScript 签名编译

- SDK：`@earendil-works/pi-coding-agent@1.6.1`、`@earendil-works/pi-ai@1.6.1`
- `tsc --noEmit` exit 0
- 覆盖：`createAgentSession`、`DefaultResourceLoader`、`defineTool`、`ctx.executeTool`、`bindExtensions`、`steer`、`compact`、`dispose`
- `skipLibCheck:true`，避免 SDK 自身 JSON import 声明阻塞；调用侧仍做严格检查。

证据：`typecheck-2026-11-30.txt`

## 4. socket 结论收窄

- mid-stream dispose：无 TCP/TLS 残留；
- completed prompt + dispose + 1.5s：仍有 `TCPSocketWrap:1`，属于 SDK HTTP dispatcher/全局连接池；不能把“无 socket 残留”推广到所有 dispose 场景。

结论：P0-02 上述三项已补证；状态仍 running，等待独立复核。
