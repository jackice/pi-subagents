# P1-04 settings doctor

- 日期：2026-12-01
- 状态：**PASS（doctor 输出）**

## 实现

- `src/integration/settings-doctor.ts`；
- `scripts/settings-doctor.mjs`；
- 复用 migration dry-run，只读。

输出：

- agentDir/cwd/trust；
- agent 数/override 数；
- 每个 agent 的 model/thinking/tools/required/optional/extensions/context；
- 未映射旧字段 warnings。

## 真实运行

- agents: 7
- overrides: 10
- warnings:
  - worker: `defaultContext`
  - spec-reviewer: `defaultContext`

原始：`settings-doctor-2026-12-01.txt`。

## 剩余

- 逐角色有效配置用户签收；
- `defaultContext` 的迁移决策。
