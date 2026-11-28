# 核心 runtime 生产安装验证

- 日期：2026-11-28
- 包：`pi-subagents@0.0.0-p0.1`
- 构建：`bun run build`，SDK/typebox external
- 安装：解包 tarball → `~/.pi/agent/packages/pi-subagents-0.0.0-p0.1`
- 验证：真实 Pi 1.6.1，真实 `~/.pi/agent`

## 产物

| 项 | 值 |
|---|---|
| bundle | `bundle/index.js`，约 79.5 KB |
| tarball | 19.0 KB，3 文件 |
| shasum | `c802815687328222a575828811e5fb88755485ff` |
| peers | `@earendil-works/pi-coding-agent`、`typebox` |
| runtime deps | 无；peer 由 Pi 供给 |

## 结果

| 检查 | 结果 |
|---|---|
| `/subagents list` | `subagent tool: active` |
| agents | 7 个（architect、integrator、planner、quality-reviewer、spec-reviewer、tester、worker） |
| 扩展加载错误 | 无 |
| 退出 | 0 |

证据：`2026-11-28-runtime-install-pty.json`。

## 限制

- 本次是本地目录安装，不是 npm registry 安装。
- `subagent` 工具真实模型调用未执行（不未经授权发起付费请求）；真实 SDK 使用 faux provider 验证。
- 仍不支持 detached 恢复、resume/reuse、parallel、完整 UI。
