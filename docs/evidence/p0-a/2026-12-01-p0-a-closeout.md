# P0-01 closeout

- 日期：2026-12-01
- 状态：证据汇总，待独立复审

## 1. 固定环境

| 项 | 值 | 证据 |
|---|---|---|
| OS | Darwin 25.6.0 arm64 | `docs/compatibility.md` §1 |
| Node / Bun | v25.9.0 / 1.3.14 | 同上 |
| Pi baseline | 1.6.1 pinned | `2026-11-28-pi-1.6.1-pinned.md` |
| SDK | `@earendil-works/pi-coding-agent` 1.6.1 | 同上 |
| 旧包 | `pi-subagents@0.90.0` MIT | `docs/compatibility.md` §3 |
| 源码 SHA | registry `gitHead` 记录；本机无 Git checkout | 同上 |

## 2. A/B/C/D 隔离配置

定义来自 `docs/evidence/p0-08/2026-11-28-initial-baseline.md`：

| 组 | 配置 |
|---|---|
| A | 备份 `pi-subagents@0.90.0` bundle |
| B | 候选 `pi-subagents-0.0.0-p0.1` bundle |
| C | OMP 19.1.1 独立宿主（仅规模参考） |
| D | Pi 1.6.1，无 subagent 扩展 |

隔离：

- `scripts/perf-baseline.py` 每个样本创建独立 `agentDir` + sessions + work；
- 从源 agentDir 复制 auth/models/settings，仅用于探针；
- 设置 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR`、`PI_OFFLINE=1`；
- 不共享候选运行目录。

样本：

- `baseline-A-5samples-2026-11-28.json`
- `baseline-B-5samples-2026-11-28.json`
- `baseline-C-clean-3samples-2026-11-29.json`
- `baseline-D-5samples-2026-11-28.json`

P0-08 已冻结预算；A/C/D 只作为基线，不用于候选门禁。

## 3. 功能清单与未支持项

见 `docs/migration-report.md`：

- 10 overrides / 7 agents；
- 真实调用分布：run 229、workflow 44、status 36、resume 25、steer 13 等；
- 支持：run/status/resume/steer/workflow/structured/reuse/worktree 等；
- 未支持/降级：ambient extensions、autoResume/auto-wake、部分扩展工具、fork 等，逐项记录。

## 4. SDD

- workflow 14/14 pass；
- helper unit 10 tests OK；
- check-config `scope: consistent`。

## 5. Gate / 多栏

属于 P0-05/P0-06，不在 P0-01 环境基线范围；P0-05 已通过，P0-06 仍 running。

## 结论

P0-01 的版本、SHA、许可、A/B/C/D 隔离配置和功能清单证据已齐；等待 reviewer 判定。
