# 回滚演练（2026-12-03，本机可执行）

目的：验证"候选 → 旧版"切换不丢数据、不误启动旧 run，并确认回滚顺序约束。

## 1. 组合与基线

| 角色 | 包 | tarball |
|---|---|---|
| 旧（本轮签收基线） | `@jackice/pi-subagents` 0.1.0（生产已装副本） | `subagents-old-0.1.0.tgz` |
| 候选 | 同版本号、当前仓库构建 | `subagents-candidate.tgz`（sha256 `33e0c0c4…`） |
| 宿主 | `@earendil-works/pi-coding-agent` | npm resolver → 1.7.0 |

## 2. 步骤与结果

| 步 | 命令 | 结果 |
|---|---|---|
| 1 种子数据 | 写入 `runs/run-new/attempts/a1/run.json`、`runtime/runs.json`、`runtime/admissions/del-1.json`、stale 锁、`capacity/slot-0.json`（state=unknown） | 数据就绪 |
| 2 安装旧版 | `npm install ./subagents-old-0.1.0.tgz` + faux provider | Pi exit 0；`active=read,bash,edit,write,subagent`；无 `pi-subagents-repair` |
| 3 升级候选 | `npm install ./subagents-candidate.tgz` | Pi exit 0；`active=…,task`；出现 `pi-subagents-repair` |
| 4 维修（**回滚前必须**） | `pi-subagents-repair --agent-dir <agent> --dry-run` | `lock.stale=true`，`slot-0: unknown → keep-unknown`，`remainingUnknown=["run-new/a1"]`、锁文件仍在 |
| 5 应用维修 | `--apply --offline-confirm --force-unknown-lock` | `removedLock=true`、`releasedSlots=[]`（unknown 槽按约定保留）、备份 `quarantine/repair-<ts>/` |
| 6 回滚 | `npm install ./subagents-old-0.1.0.tgz` | Pi exit 0；`active=…,subagent`；`pi-subagents-repair` 消失 |
| 7 数据核对 | 读取 `runtime/runs.json` 与 `runtime/admissions/del-1.json` | `runs.json` 1 条（run-new），admission 保留；旧版忽略未知目录，未报错 |

## 3. 回滚顺序约束（重要）

1. **先维修再回滚**：`pi-subagents-repair` 只存在于候选包；回滚后 stale 锁/unknown 槽将无法被工具处理（只剩手工离线流程）。因此回滚前必须完成 `--dry-run` 复核与 `--apply`（或明确保留并在下一次升级后处理）。
2. 回滚只替换扩展包，不删除 `subagents/runs`、`runtime/admissions`、`quarantine/`；旧版不读取 admissions，但保留文件不影响启动。
3. 不自动重放旧 run：回滚后旧版只按 `runs.json` 恢复，种子数据中的 `run-new` 为 succeeded，未被重新执行（无模型调用）。
4. 版本号相同（0.1.0）时用 tarball 显式覆盖，不能依赖 semver 判断"是否升级"。

## 4. 未覆盖

- 真实 TUI 下的 `/subagents help`/`list` 交互（需在场）；
- 旧版 0.90.0 回滚（本机未保留 0.90.0 tarball，仓库文档记录为历史基线）；
- 用户 SDD Skill 回滚（迁移尚未应用）。

## 5. 复跑

见 `combination.md` 第 5 节；把候选/旧 tarball 换成第 1 节两张表即可，步骤 2→7 顺序不变。
