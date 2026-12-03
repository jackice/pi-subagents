# H5 packed 组合验证（2026-12-03）

真实安装组合：用四个已构建/已冻结的 tarball 在**全新 prefix** 安装，并驱动真实 Pi 1.7.0（faux provider，无网络模型调用）。

## 1. 组合与完整性

| 包 | 版本 | tarball sha256 | 来源 |
|---|---|---|---|
| @jackice/pi-ui | 0.9.3 | `3195658b70f9a61184ec125399171b8f97fe8cd237cb1e46d0e3004b58583cf4` | 生产已装副本（dist 已构建） |
| @jackice/pi-tool-ui | 1.2.6 | `e9f1e14c502d3f5ce1f6029bf9e7946fba1fc75917f21020ef4f9b35d0d95057` | 生产已装副本（`--ignore-scripts`，dist 已构建） |
| @jackice/pi-approval-gate | 0.2.0 | `61ac4cad63c9988f85881a6e8bf9ac7b38b16614ca13957361ae8f5bb8e0b2b1` | 仓库 `c9d6bc9`（含 headless 修复） |
| @jackice/pi-subagents | 0.1.0 | `33e0c0c44900d9fcc9e48d0da0f9abb07a526704ed754068b2d2638773d7f852` | 仓库当前候选（`npm pack` 触发 prepack build） |

安装结果（`npm install ../pkgs/*.tgz`）：136 个包，resolver 解析出
`@earendil-works/pi-coding-agent` **1.7.0**，四个自维护包版本与上表一致；`node_modules/.bin` 同时生成 `pi` 与 `pi-subagents-repair`。

## 2. 真实宿主加载（无模型网络）

命令（临时 agentDir、`--no-session`、faux provider、四个扩展按 pack 路径显式加载）：

```bash
pi --agent-dir <tmp>/agent --no-session -p "reply with H5_COMBINATION_OK" --model h5/ok \
  -e faux.mjs \
  -e node_modules/@jackice/pi-subagents/bundle/index.js \
  -e node_modules/@jackice/pi-tool-ui/dist/index.js \
  -e node_modules/@jackice/pi-approval-gate/index.ts
```

结果：stdout `H5_COMBINATION_OK`，exit 0，无扩展加载错误。

加载期工具快照（`evidence/h5/loaded-tools.json`）：

- `active: read,bash,edit,write,task` —— 模型侧只出现 `task`（旧 `subagent` 不再注册）；
- `task.source = .../node_modules/@jackice/pi-subagents/bundle/index.js`；
- `bash.source = .../node_modules/@jackice/pi-approval-gate/index.ts` —— Gate 仍是 bash 的注册来源（行为权威仍由 H0 的负测保证）；
- pi-tool-ui 对 `task` 不注册渲染器（passthrough），加载顺序未产生冲突。

## 3. packed repair CLI（T64）

在同一个临时 agentDir 造一条 stale 锁 + 一条"可证明未执行"的 reserved 槽：

- `pi-subagents-repair --agent-dir <tmp>/agent --dry-run` → `lock.stale=true`、`slot-0: release-unstarted`、锁文件仍在（只读）；
- `--apply --offline-confirm --force-unknown-lock` → `removedLock=true`、`releasedSlots=["never-started/attempt-1"]`、备份目录 `subagents/quarantine/repair-<ts>/`，重复执行幂等。

发现并修复一个真实缺陷：硬链接锁获取成功后未删除临时文件，会遗留 `transaction.lock.<pid>.<uuid>.tmp`。已在 `src/runtime/lock.ts` 修复，并新增 `[T64] acquiring and releasing the runtime lock leaves no temp files behind`。

## 4. 本次未验证（需用户/后续）

- 真实 Ghostty/tmux TUI 画面（T49/T52/T60/T72）与性能预算对照；
- 真实付费模型（默认禁止）；
- Gate 新版本未发布到 registry：本次组合用的是本地 tarball，正式发布需先发 Gate 再复验（T63 的"实际组件 tarball"要求已满足，registry 安装待发布后）。
- CI 首次实跑（需 push 后看两个 job 报告）。

## 5. 复跑

```bash
# 打包（pi-ui / pi-tool-ui 用生产已装副本；gate / subagents 用仓库）
mkdir -p /tmp/h5/pkgs
(cd ~/.pi/agent/npm/node_modules/@jackice/pi-ui && npm pack --pack-destination /tmp/h5/pkgs)
(cd ~/.pi/agent/npm/node_modules/@jackice/pi-tool-ui && npm pack --ignore-scripts --pack-destination /tmp/h5/pkgs)
(cd ~/dev/src/github.com/jackice/pi-approval-gate && npm pack --pack-destination /tmp/h5/pkgs)
(cd ~/dev/src/github.com/jackice/pi-subagents && npm pack --pack-destination /tmp/h5/pkgs)

mkdir -p /tmp/h5/app && cd /tmp/h5/app && npm init -y && npm install ../pkgs/*.tgz
# 然后按第 2、3 节命令执行（faux.mjs 见 H0 探针同款）
```
