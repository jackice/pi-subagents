# H4 迁移与回滚

日期：2026-12-09。本轮无 durable schema 变更；候选只包含代码与 `pi-ui` 依赖升级（`^0.10.2 → ^0.11.1`）。

## 安装前准备（installEligible 之后才执行）

1. 记录当前生产包与锁：
   ```sh
   cp -a "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm/package.json" /tmp/pi-subagents-preinstall-package.json
   cp -a "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm/package-lock.json" /tmp/pi-subagents-preinstall-lock.json 2>/dev/null || true
   npm ls -g --json > /tmp/pi-subagents-preinstall-npm-ls.json 2>/dev/null || true
   ```
2. 保存候选：
   - `candidates/jackice-pi-subagents-0.2.2.tgz` SHA-256 `8b2d0314…`；
   - `candidates/jackice-pi-ui-0.11.1.tgz` SHA-256 `d8d6b54d…`。
3. 确认运行中的后台任务已结束或记录精确 runId；不以 UI 关闭停止 runner。

## 安装

使用 Pi 官方安装入口安装候选 tarball（二选一，取决于本机实际配置）：

```sh
pi install <path>/jackice-pi-ui-0.11.1.tgz
pi install <path>/jackice-pi-subagents-0.2.2.tgz
```

安装后验证：唯一 `task` 工具、`/subagents` 命令、v2 Facade、Workflow 嵌套 task、历史记录可读、HUD 正常移除。证据写入 `evidence/h4-postinstall.json`。

## 回滚

若安装后 smoke 失败：

1. 停止新会话使用候选扩展；不删除已提交的运行记录或历史。
2. 恢复安装前包与锁（或直接安装上一已验证版本的 tarball）：
   ```sh
   cp /tmp/pi-subagents-preinstall-package.json "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm/package.json"
   cp /tmp/pi-subagents-preinstall-lock.json "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm/package-lock.json" 2>/dev/null || true
   ```
3. 重新安装上一版本并重启 Pi；确认唯一 task、v2 Facade、Workflow、Gate、历史可读。
4. 记录失败命令、原始输出与恢复后的版本；不把失败候选标为 pass。

## 边界

- 本轮不迁移 durable 数据；若发现需要 schema 迁移，停止并单独评审。
- 不通过删除运行记录掩盖回滚。
