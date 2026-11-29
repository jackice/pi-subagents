# 中立路径生产安装

- 日期：2026-11-29
- 变更：候选从 `~/.pi/agent/packages/...` 移到 `/Users/jackice/.local/share/pi-subagents/pi-subagents-0.0.0-p0.1`
- 原因：原路径祖先 `dotfiles/node_modules` 使 peer 解析到第二份 Pi SDK 1.7.0
- settings：`packages` 使用绝对中立路径；备份 `settings.json.bak-neutral-path`
- 验证：pinned Pi 1.6.1 `/subagents list` → `subagent tool: active`

证据：`../p0-08/neutral-install-list-2026-11-29.json`。
