# Optional skills

- 日期：2026-11-28
- 范围：required + optional skills
- 状态：可用

## 实现

| 项 | 行为 |
|---|---|
| 配置 | `skills: { required: [...], optional: [...] }`；旧数组仍视为 required |
| required | 预加载完整 `SKILL.md` 正文，大小限制 32 KiB/项、96 KiB/总 |
| optional | 只注入 name/description/path 元数据；正文由 read 按需读取 |
| 工具要求 | optional 非空时必须有 `read`，否则配置错误 |
| 冲突 | 同名 required/optional 拒绝 |
| 缺失 | required/optional 缺失都明确报错 |
| detached | optional 元数据随 manifest 传入子进程 |

## 验证

| 检查 | 结果 |
|---|---|
| optional 元数据注入 | PASS，不含正文 canary |
| 无 read 拒绝 | PASS |
| 全量测试 | **101/101 pass** |
| 生产包 | 35.3 KB；`subagent tool: active` |

证据：

- `optional-skills-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-optional-skills-install-pty.json`

## 限制

- optional 只给元数据/路径，不保证引用资料不可变；无 digest drift。
- 不提供 skill 文件级沙盒。
- 项目 skills 仅在 project trust 时参与。
