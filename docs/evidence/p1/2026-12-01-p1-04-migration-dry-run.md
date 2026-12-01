# P1-04 migration dry-run

- 日期：2026-12-01
- 状态：**PASS（dry-run）**

## 实现

- `src/integration/migration-dry-run.ts`；
- `scripts/migration-dry-run.mjs`；
- 读取 global `settings.json` 与 canonical `subagents/settings.json`；
- 输出 effective agents、overrides keys、未映射旧字段 warnings；
- 不写任何配置。

## 测试

`tests/unit/migration-dry-run.test.ts`：

- 旧 `permissions` / `excludeTools` 进入 warnings；
- settings 文件 hash 前后一致。

## 真实运行

```text
agentCount: 7
overrideCount: 10
warnings: 3
```

原始脱敏报告：`migration-dry-run-2026-12-01.json`。

## 剩余

- 独立 settings doctor UI/命令；
- P1-04 的配置迁移逐角色签收。
