# 中立安装 detached runner Gate 加载失败

- 日期：2026-11-30
- 现象：self-contained runner 启动后 ready 超时。
- 详细错误（已序列化 extension error）：

```json
{
  "path": "/Users/jackice/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts",
  "error": "Failed to load extension: Cannot find package '@earendil-works/pi-agent-core' imported from .../bundle/detached-runner.js"
}
```

后续补齐 typebox/peer 包后又出现：

```text
Cannot find module '../dist/babel.cjs'
```

- 说明：中立路径下 runner/Gate 的 peer 依赖图未闭合；不是 HUD/render 问题。
- 影响：active UI redraw 无法通过真实 background run 测量；`/subagents list` 仍通过，但含 Bash 的 background 子代理不可用。
- 已回滚自包含 runner 构建实验，生产包恢复为原构建；仅保留错误序列化改进。
- 下一步：用正式 Pi 安装器/完整依赖安装，确保 Gate + SDK peer 图闭合，再验证 ready。
