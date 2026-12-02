# npm 发布与生产切换

- 日期：2026-12-02
- 状态：完成

## npm

```text
@jackice/pi-subagents@0.1.0
https://registry.npmjs.org/@jackice/pi-subagents/-/pi-subagents-0.1.0.tgz
sha512-1GV6aeHsv597vmVkC8gNFlMgcktHrrlHb0/ENnHjv67AcJq3UDc3Sr/bT3QvoQuZugxb9ZiutCS171y78opfRQ==
```

## 生产

```bash
pi install npm:@jackice/pi-subagents@0.1.0
pi remove /Users/jackice/.local/share/pi-subagents/pi-subagents-0.0.0-p0.1
```

生产 settings 中 `pi-subagents` 仅保留：

```text
npm:@jackice/pi-subagents@0.1.0
```

## 验证

真实用户 agentDir Pi 1.7 TUI：

- `/subagents help` 命中；
- `/skills` 命中 `test-driven-development`；
- 无本地旧入口重复。

## 回滚

- settings 备份：`~/.pi/agent/settings.json.bak-20261202-203507`；
- 旧候选/0.90.0 备份仍在 `~/.pi/agent/backups/`。
