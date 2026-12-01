# P0-07 resources decision

- 日期：2026-12-01
- 状态：**用户签收**

## 事实

- 7 个核心 skill SHA256 与 `docs/migration-report.md` §7 一致；
- `brainstorming` 文件存在；
- 核心 skill 目录未发现 LICENSE 文件；
- 旧 `skills` 默认 optional。

## 用户决定

- 全部 skills 按 **optional** 按需加载；
- 不新增 required；
- 接受 skill 为本地/用户自备资源；
- 许可证缺失作为残余风险；
- 发布若包含这些 skill，另行许可审查。

决策：`docs/decisions.md` P0-07-RES-01。
