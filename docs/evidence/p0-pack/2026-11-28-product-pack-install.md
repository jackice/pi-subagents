# 产品命令 pack 与隔离安装

- 日期：2026-11-28
- 范围：当前产品 shell（reconcile/doctor/cleanup/status/inspect），不是完整 subagent runtime
- 构建：`bun run build`
- 打包：`npm pack`
- 隔离加载：`npm pack` 产物解包 → `pi install <dir>` → 真实 Pi 1.6.1 PTY

## 产物

| 项 | 值 |
|---|---|
| tarball | `pi-subagents-0.0.0-p0.1.tgz` |
| package size | 11,912 bytes |
| unpacked | 57,404 bytes |
| files | `README.md`、`bundle/index.js`、`package.json` |
| shasum | `91cb9beb3fad0cd720ce5cea63e19a0b85030a57` |
| runtime imports | 仅 Node 内建模块 |

## 验证

| 检查 | 结果 |
|---|---|
| `bun build` | 11 modules，`bundle/index.js` 53.1 KB |
| 解包后 `pi install <dir>` | 写入隔离 agent settings |
| PTY 启动加载 | 无扩展错误 |
| `/subagents` | 显示 `Usage: /subagents reconcile` |
| 退出 | 0 |

证据：

- `2026-11-28-product-pack.txt`
- `2026-11-28-product-install-pty.json`

## 限制

- `pi install <tarball>` 会把 `.tgz` 本身写入 packages，加载时报 `Unknown file extension ".tgz"`；本次使用“解包目录安装”，不是 registry 安装。
- 仅为产品命令 shell 的 pack 验证，不证明 P0-03 的 executor pack、peer 解析或 npm registry 干净安装。
- 包名仍为 `pi-subagents`，不能与已装 `0.90.0` 同时启用；未发布、未替换生产。
