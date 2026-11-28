# P0-05 Gate 0.2.0 headless 最小探针

- 日期：2026-11-28
- 环境：Pi 1.6.1、Gate 0.2.0（`/Users/jackice/dev/src/github.com/jackice/pi-approval-gate/index.ts`）、Node v25.9.0
- 证据：`gate-headless-2026-11-28.txt`
- 探针：`probes/p0-gate/headless.mjs`
- 结论：**P0-05 仅完成最小切片，status = running；不得标记 passed。**

## 1. 已验证

### 1.1 显式加载与 source 校验

- `DefaultResourceLoader({ noExtensions:true, additionalExtensionPaths:[gateIndex] })` 实际加载 Gate 0.2.0，extension count=1，errors=[]。
- `sourceInfo.path` 为 Gate `index.ts`；`source` 为 `cli`。
- `tools:['bash']` 后 active/callable 均只有 `bash`；`getAllTools()` 中 bash 的 path 等于 Gate 入口。
- 没有加载 ambient 扩展；Gate 通过显式受信入口加载。

### 1.2 严格策略 + headless

- `SettingsManager.inMemory({ approvalGate: { mode:'strict', guard:'uv' } })`。
- 安全命令 `printf P0_GATE_SAFE`：`isError=false`，输出 `P0_GATE_SAFE`，约 11ms。
- 危险命令 `rm -rf <canaryDir>`：`isError=true`，文本 `Blocked by approval gate (deny); command was not executed.`，约 1ms；canary 文件仍存在。
- `pip install requests`：被 uv guard 阻断，返回 `pip is disabled` 提示，约 1ms；未 spawn。
- 三个决策均未挂起；headless 无交互批准路径。

### 1.3 事件语义

- 危险与 uv 被阻断的调用仍产生 `tool_execution_start` / `tool_execution_end`；本探针中 `executionStarts=3`，但只有安全 printf 实际执行。
- 再次确认：**不能把 `tool_execution_start` 当作实际副作用证据**；必须使用输出、canary、退出码与 `tool_execution_end` 语义综合判断。

## 2. 未验证 / 限制

- 未覆盖 Gate `docs/security-review.md` R2/R3 的 spawn 竞态；未测试取消请求与 spawn 的竞争。
- 未测试 `!` / `!!` / user_bash 路径。
- 未测试 TERM/KILL、shell 后代清理、孤儿进程、进程组身份。
- 未测试 pending approval 队列/timer 泄漏（本 headless 路径直接 deny，未产生 pending）。
- 未测试 `approvalGate.guard` 的缺失/错误值、prefix、shellPath、uv guard 完整规则。
- 未验证 Gate 0.2.0 与 Pi 1.6.1 的完整 A/B（父 TUI Gate 未回归）。
- 未验证 allow 策略下的真实命令执行与输出截断。

## 3. 后续

1. P0-05 补 R2/R3 竞态：在 fsAccess await 与 spawn 之间注入取消/替换，验证危险命令 spawn=0。
2. 补 user_bash/`!`、TERM/KILL 后代清理、pending=0 资源检查。
3. 与父 TUI Gate A/B 对比，确认父策略不退化。
