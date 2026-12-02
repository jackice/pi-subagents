# H0 探针（可复现）

所有探针默认离线：临时 `cwd`/`agentDir`，faux provider，不读取用户 `~/.pi/agent` 配置（Gate 探针只读取已安装 Gate 入口路径）。
输出为 JSON（`pass` + `checks`），失败以非零退出码表示。

## 运行

```bash
# 在任一已安装依赖的 checkout 内运行（最低端 1.6.1 或生产端 1.7.0 均可）
node probes/h0/host-contract-probe.mjs
node probes/h0/host-renderer-probe.mjs
node probes/h0/gate-headless-probe.mjs
node probes/h0/task-contract-probe.mjs
node probes/h0/abort-probe.mjs
node probes/h0/fs-primitives-probe.mjs

# 红测（在未修复的 0.1.0 上运行；固定演示当前缺陷）
node --experimental-strip-types probes/h0/red-tests.mjs

# pi-ui 干净消费者（仅 pi-ui + get-east-asian-width，无 Pi/无 pi-tui）
node probes/h0/ui-consumer-probe.mjs <abs path to @jackice/pi-ui/dist/index.js>
```

环境变量：
- `PI_SUBAGENTS_TEST_GATE_ENTRY`：覆盖 Gate 入口路径（默认 `~/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts`）。

## 覆盖

| 文件 | 计划条目 | 关键断言 |
|---|---|---|
| `host-contract-probe.mjs` | H0-06③、H1-02 身份、§7.7 统计 | inline `extensionFactories` 守卫阻断真实 dispatch；toolCallId 对应 assistant entry 已持久化且唯一匹配；active/callable/getAllTools 可核对；`subscribe` 返回 unsubscribe；`getContextUsage` 形状 |
| `host-renderer-probe.mjs` | H0-06① | call→result 单卡片（call 组件按 state 懒渲染）；shared state；`lastComponent` 观测；**self 模式无宿主 padding，renderer 收到 outer width**；default 模式对照 padding；前导空行 |
| `gate-headless-probe.mjs` | H0-06④ | 危险命令 deny 且无副作用；always-ask 在 print 下不挂起；bash 来源=Gate（辅助）；同名注册冲突 fail closed |
| `task-contract-probe.mjs` | H0-07 | flat schema 接受；参数完整；`onUpdate`→`tool_execution_update`；旧 `parallel` 在执行前被拒；`executionMode` |
| `abort-probe.mjs` | H0-07 | `session.abort()` → 工具 `signal.aborted`，等待型工具返回 `wait_cancelled` |
| `fs-primitives-probe.mjs` | H0-06⑤ | `linkSync` 独占创建 `EEXIST`；temp→fsync→rename→目录 fsync |
| `red-tests.mjs` | H0-03 | H01 跨进程写丢 50%；H03 旧 attempt 不可查；H02 释放删掉新 attempt 槽；H12 surrogate 切断；H17 打包 7 份 Skill |
| `ui-consumer-probe.mjs` | H0-04 | pi-ui 根导出、0–120 列不越界、注入净化、ZWJ 策略、`StatusLine.meta` 必须是字符串 |

## 已固化的实现约束（来自探针）

1. `renderShell:"self"` 的扩展自己应用 `outputPad` 并把内容 wrap 到传入 `width`；宿主不加 padding、不裁剪。
2. `renderCall` 返回的组件必须在 `render()` 时读取共享 state，否则 result 出现后 call 仍重复渲染。
3. 被 `tool_call` 守卫阻断的调用仍会发 `tool_execution_start` → 指标需区分 blocked。
4. `getContextUsage()` 空会话 `tokens:0`，不能把 0 当 unknown。
