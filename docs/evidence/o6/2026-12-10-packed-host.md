# Q28 packed-host 签收

日期:2026-12-10
宿主:macOS arm64 / Pi 1.8.0 + 1.6.1 / tmux 3.8
证据:`docs/evidence/q28/q28-packed-host.json`

## 候选

- `jackice-pi-subagents-0.3.10.tgz`
- SHA-256:`03f918fc8cfe17b9384d3fa6d1557d7a9388d519645ac97a77127f7154bc62ba`
- 安装后 `node_modules/@jackice/pi-subagents/package.json` 版本:`0.3.10`

## 实际安装与混装

在隔离的 `agent/npm` 中执行真实 `npm install`:

- `jackice-pi-subagents-0.3.10.tgz`
- `jackice-pi-ui-0.11.4.tgz`
- `@jackice/pi-session-todo@0.1.3`
- `@jackice/pi-tool-ui@1.3.3`
- `@jackice/pi-prompt@0.4.2`

`settings.packages` 使用 `npm:@jackice/pi-subagents` 与上述三个扩展,验证 resolved 安装而非本地 bundle 参数。

## 结果

| 场景 | 结果 |
|---|---|
| Pi 1.8.0 + 当前 0.3.10 | `/subagents dashboard` 打开新 Hub,`[1 Runs]`、reviewer、`Q28 PACKED 中文任务`、`PACKED_RESULT` 可见 |
| 回滚 0.3.0 | 同一数据目录打开旧 dashboard(Tasks),旧 run 可读,无崩溃 |
| 前滚 0.3.10 | 同一数据目录重新打开新 Hub,数据仍可读 |
| Pi 1.6.1 | 同一 agent 目录、同一安装,新 Hub 与 reviewer 可见 |
| 混装 | session-todo / tool-ui / prompt 同时加载,Hub 正常 |
| HTML export | `pi --export` 生成 285,256 字节 HTML |
| 五尺寸 | `docs/evidence/q29/2026-12-10-visual.md` 的 tmux 40×12/64×18/80×24/120×30/240×60 矩阵通过 |

## 范围说明

本项按实际可用宿主签收 macOS arm64 packed host。本机没有可用 Linux 容器/VM(OrbStack 未启动),未声称 Linux 平台矩阵;其余 Q29 视觉、Q30 评审与全量测试在最终门禁中分别通过。
