# UI 一致性 H0 验收基线

状态：**H0 通过，允许进入 H1。** macOS 与 Linux 基线、真实 Ghostty/tmux 主题与中文 IME 已取证；34 条预期红测仍是 H1–H4 修复输入，不是 H0 失败。未修改运行时、生产安装或生产配置，未发布，未调用付费模型。

## 冻结源码与依赖

| 对象 | 冻结证据 |
|---|---|
| 实施计划 | `dotfiles/docs/pi-subagents/pi-subagents-ui-conformance-plan-v1.1.md`；SHA-256 `26c0341e066f87ec1c6a9f2d48666714d58d626452fb2600e2dd8fa9877dde46` |
| pi-subagents | 0.2.2 / `0612282a7f5bca919af2f96ac4ba226ef1490f87` 独立 Git 检出，加本轮仓库 `bun.lock`；探针、文档变更不进生产 bundle |
| pi-ui | 0.11.1 / `9768b83540189746d5139d475838ac31f2299b2a` 独立干净检出；根锁 SHA-256 `c90c34c6e99ba5e07985cbbcb16d10472c1a276a5528c6be55ba54075f9074f0` |
| pi-tool-ui PTY helper | `f041f85e66d41243605c425818d54ed2705ffbf6` 的 `git archive`，显式传入 helper 目录 |
| pi-workflow | `a75648a0cde58322d4b4af40154cf4d2d5143e3e`；定向 Host SDD 嵌套任务夹具 |
| 工具 | macOS arm64、Node 25.9.0、Bun 1.3.14、npm 11.15.0、pnpm 11.17.0；Python 3.12.13 / pyte 0.8.2 / wcwidth 0.9.6；Pi 最低 1.6.1／历史 1.7.0／实装 1.8.0；tmux 3.8、Ghostty 1.4.0 |

`5c0e6c0d..0612282a` 只含 `41aad55`（空 Task receipt 不得显示成功）及 `0612282`（0.2.2 发布）；三处变更为包清单、Task Card、相应测试。该空 receipt 分支只做回归。

**冻结安装已恢复：** 原锁 SHA-256 `324871d46254aa647c498d62f327023c183303ac115aa9aa757358a9f256f507` 声明 pi-ui `^0.10.0` / 0.10.0，包清单已为 `^0.10.2`，旧 `bun install --frozen-lockfile` 退出 1。新锁只同步约束和解析项至 0.10.3，SHA-256 `ea2d3eafc7f36cdd1b715f315b5786918e14dc62a99a75fa01191959a5f7381e`。将仓库新锁复制到无 `node_modules` 的独立 Git 检出后，冻结安装退出 0；未把依赖升级到 0.11.x 或改生产锁。

**生产依赖仍只读：** `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm` 的 `npm ls` 在启动轮报告安装的 pi-subagents 0.2.2 不满足根清单 `^0.1.2`。实装 Subagents 从根解析 pi-ui 0.10.3，pi-tool-ui 1.3.3 从自身嵌套解析 pi-ui 0.11.1；本轮没改变这两项。两个隔离真实宿主安装了两份 H0 tarball，实际 Subagents 仍解析它自己 `^0.10.2` 的 0.10.3，根另有 0.11.1；不声称生产 bundle 已迁移。复制未改的 `tool-card.ts/format.ts` 到根只解析 pi-ui 0.11.1 的临时目录后，同一真实宿主组件内的 Task Card 几何通过，属于复用接口验证而非发布包迁移。

| 包或入口 | SHA-256 | npm integrity |
|---|---|---|
| H0 `jackice-pi-subagents-0.2.2.tgz` | `c0c7f19a0e991b7f1f99ab471ce8f78db8c44621ef1102a1d80e9dfd2412586c` | `sha512-P7m84/E8Vbz7k5u6hl1v6Q092DdCxZIrVuOtpF+MrJPRpinAggfF1JyUDcxp6dR/OQZ2dOZCL6VZ4nCR/jlIgQ==` |
| H0 `jackice-pi-ui-0.11.1.tgz` | `d8d6b54d54aca0a8c84bc4c144a329dbc651f771f96758cd7cf935920555bb65` | `sha512-kwhEbhCXmF4qOwEfOZkrESNJdt+Pu7kB8ENZzscDrZsrGdpcJaWEBbZeyakWkNnEN3zJuYXlcBsxdhKRRdyV3Q==` |
| `@jackice/pi-subagents/bundle/index.js` | `28d9075bbcb63fb422e3555bf093f3f6a18a6cdf53f5d364e13f50ea34c99ca7` | 启动轮实装与 H0 检出产物一致 |
| Subagents 解析的 `@jackice/pi-ui/dist/index.js`（0.10.3） | `fa37e4dae92a2ed2d0f8ff71664db4e0f17bb13e314cf3294fbfaa0506f6eca1` | 启动轮实装与隔离消费端一致 |

## 通过的基线检查

| 检查 | 实测 |
|---|---|
| pi-subagents `bun install --frozen-lockfile`、`bun run typecheck`、`bun run build`、`bun run test`、`npm pack --dry-run`、`npm pack` | 均退出 0；正常测试 **399/399**，0 跳过。包含 v2 Facade、managed workspace，并在带 `.git` 的检出覆盖此前 archive 运行失败的 T62；新 RED 夹具独立执行后 typecheck 仍过。 |
| pi-ui 根和 `compatibility/` 各自冻结安装，`typecheck`、`test`、`test:compat`、`build`、`npm pack --dry-run`、`npm pack` | 均退出 0，主测试 **341/341**、兼容测试 **71/71**。净消费者只安装 pi-ui 与 `get-east-asian-width`，公开导出、列宽、ANSI/ZWJ 安全契约与样式接口通过。 |
| Workflow SDD | `node --test tests/unit/host-sdd.test.ts` 1/1；该测试是隔离 nested Task 协作夹具，不冒充 H4 的用户生产安装。 |
| 公开宿主契约 | Pi 1.6.1/1.8.0 上三套探针共 6 次退出 0：共享 renderer state、`lastComponent`、`argsComplete`、partial/final、展开/收起，onUpdate、SDK 真实工具事件与上下文；self shell 收 outer width。真实 widget factory 观察到 `requestRender` 后第二帧；`custom` 50% 宽和 90% 高，在 40×12 / dark 为 20 列×10 行，在 120×30 / light 为 60 列×27 行。 |
| A 层：真实 Pi + faux renderer | 1.6.1、1.7.0、1.8.0 的 pad 与 HTML 导出全部退出 0：24 个间距样本覆盖 40/100 列和配置 0/1/2/4，实效是 0/1/1/1、左右对称且单框。Pi 的 `SettingsManager.getOutputPad()` 明确只返回 `0 \| 1`；不是扩展漏 pad。另在 1.6.1 与 1.8.0 的真实 `ToolExecutionComponent` 传入 0/1/2/4 × 40/100 列，验证共 16 个样本左右一致且只应用一次。HTML 既有探针验证单个预渲染工具及展开成功/失败状态，不把它当原生产执行。 |
| B 层：真实 packed Task | 1.6.1/1.8.0 在 80×24 各通过单成员运行；各五尺寸 40×12、64×18、80×24、120×30、240×60 的前台两成员均成功、cleanup confirmed、单卡。1.8.0 在 120×32 实测展开、Dashboard 换焦点/搜索、历史 Inspector 搜索；真实前后台各四成员输出 3300 字符（中文、换行、列表、fence、长路径、ANSI），均成功并保留逻辑行；后台历史卡仍为 admitted。真实屏幕记录在 `pty/`；未签收完整 H4 UI。 |
| PTY 可移植性 | macOS 三宿主与隔离 Linux 两宿主正例通过；缺少辅助目录时明确失败。Linux 运行细节见[跨平台补签](#跨平台补签)。 |

渲染基线：`node scripts/perf-render.mjs` 三轮预热后采 200 次每视图。保持历史 p95 阈值 Card 2 ms、Inspector 15 ms；这里是微基准，不替代真实 TUI/lifecycle 预算。

| 视图 | p50 (ms) | p95 (ms) | max (ms) |
|---|---:|---:|---:|
| Task Card | 0.001459 | 0.005125 | 0.236791 |
| Inspector | 0.050833 | 0.094333 | 1.604083 |

同一测量进程 RSS 91,619,328→97,517,568 bytes；heap used 10,329,944→10,633,280 bytes。不是长运行泄漏判定。

## 缺陷／断言矩阵

三份预期 RED 夹具只在 H0 显式运行，不混入正常 suite。叶级结果 **10 PASS / 34 RED**，0 跳过；运行时 TAP 另计 2 个失败父测试，不重复计数。RED 为观察到的目标行为失败，不是安装或夹具报错。

| 缺陷 | H0 证据 | 后续验收 |
|---|---|---|
| F01–F03 | RED：详情无分区、正文折单行、精确 Inspect 不受理、同角色批次仍平铺 | U04/U07/U08，长输出截断后从 A 命令定位 A 的完整结果 |
| F04 | RED：确认窗口重排时 cancel/steer 指向别项、过滤后错失仍可见目标、目标消失或 resume 后仍可提交旧确认；全部是本地控制 spy | U01–U03，重复确认、真实授权与 scope fence |
| F05 | PASS：review verdict 独立、历史卡不跟随 Dashboard 当前 attempt；RED：partial 指标不见、HUD 把失联计 running | U04–U06/U13；统一投影、缺失与冲突 |
| F06 | PASS：容量 2 的 2/4 成员初始与最终顺序、结果归属正确；RED：其他成员先完成时前台 partial 不显示终态 | U14–U17；初始快照竞态、首次/reattach、实时指标与旧 revision 去重 |
| F07–F08 | RED：HUD 挂载 1／替换 3／移除 1；Dashboard/Inspector 极矮仍超高，空闲 Dashboard 重绘。宿主公开视口和 widget 能力通过实机 PTY 验证。 | U10/U18；禁止空闲轮询、验证 dispose/节流/render I/O |
| F09–F10 | PASS：冻结锁修复，兼容复用、实际 resolver 与 padding 责任已取证 | H2/H4 再确认最终包配对及全量 U12/U19，不提交期望范围以外的依赖升级 |
| F11 | 0.2.2 空 receipt 现有回归通过；6 RED：查询/partial/取消虚标，wait、旧正文或真实终态正文丢失 | U11 完整 action matrix 与非执行结果语义 |
| F12/F16 | 5 RED：缺清单/证据、跳过测试、跳过 pack、仅 A 层证据都可错误通过当前门禁；B 层另有真实 Task 基线 | U21，严格绑定证据来源、环境、候选哈希，分别验证安装前后 |
| F13 | 4 RED：极窄缩进超宽、大小写折叠后高亮偏移、组合字符/ZWJ 退格错误 | U09/U10 全宽度、注入与 resize 矩阵 |
| F14 | 当前同域允许、异分支/异 session 拒绝，历史同域允许；两条历史异域 RED。Standalone/managed 合法请求只提交一次，managed 无令牌拒绝；一条 RED 证明无 ACK 的本地收据被标为 delivered。 | H1 必须保留先证授权、再读精确 attempt；补错 ref/nonce/sequence/commandId ACK 与真实 transport 端到端断言，不拿门闩或终态当证据。 |
| F15 | macOS 三宿主与 Linux 两宿主 PTY 探针均通过；缺辅助目录的负例均明确失败 | H4 仍须使用当时的同一候选产物跑完整门禁 |

## 工件与复跑入口

本轮原始证据：`/private/tmp/pi-ui-h0-accept.1ZuhpY/artifacts`。保留包、视口 JSON、`pty/packed-*.log` 原屏幕、`host-{renderer,contract}-*.json`、三份 `ui-conformance*.tap`、`render-baseline.json`；旧启动轮证据仍在 `/tmp/pi-ui-h0.lTxjXm/artifacts`，不混用。工作目录只是本轮工件路径，脚本没有隐式依赖它。

```sh
# 从独立 pi-subagents 检出执行；按记录的包/锁组合安装。
bun install --frozen-lockfile
bun run typecheck && bun run build && bun run test
node --test tests/fixtures/ui-conformance{,-runtime,-control}-h0.test.ts # 预期退出 1
node probes/h0/host-contract-probe.mjs
node probes/h0/host-renderer-probe.mjs
node scripts/perf-render.mjs
# PI_TOOL_UI_PTY_DIR 指向已冻结 helper；PI_BIN / PI_EXPECT_VERSION 指向实际被测宿主。
python3 -B tests/pty/task-pad.py
python3 -B tests/pty/task-export.py
python3 -B tests/pty/host-viewport.py
# Pi CLI 在 PATH 首位；独立 HOME/TMUX_TMPDIR，EXT 指向隔离包的 bundle。
PI_H5_MEMBERS=1 PI_H5_MODE=foreground PI_H5_WAIT=1 bash probes/h5/task-ui-tmux.sh 80 24 "$EXT"
PI_H5_MODE=foreground PI_H5_WAIT=1 bash probes/h5/task-ui-tmux.sh 80 24 "$EXT"
PI_H5_MEMBERS=4 PI_H5_MODE=background PI_H5_WAIT=3 PI_SUBAGENTS_TEST_OUTPUT="$RICH_TEXT" bash probes/h5/task-ui-tmux.sh 120 30 "$EXT"
PI_SUBAGENTS_EXTENSION="$EXT" bash probes/h5/ui-controls-tmux.sh
```

## 跨平台补签

| 项目 | 实测证据 |
|---|---|
| Linux 冻结安装与发布脚本 | OrbStack 内 Debian Bookworm `linux/arm64`、Node `22.23.5`、Bun `1.3.14`、pnpm `11.17.0`、tmux `3.3a`。源码 SHA、锁文件与本报告冻结基线一致。分开联网安装依赖和 `docker run --init --network none` 验证。`bun run verify:release` 退出 0：394 通过、0 失败、5 跳过，165 项必测无违例；tarball SHA-256 与 macOS 基线一致。见 [Linux 门禁报告](evidence/h0-linux-release.json)。这是独立 Linux 容器复跑 GitHub 工作流命令，不冒充 GitHub 托管作业。 |
| Linux 环境失败归因 | 首轮精简镜像没有 `ps`，而 detached runner/进程树需要 `ps` 读取 PID 启动时间及进程组；首轮失败保留原始报告。为补齐与标准 Linux 执行器等价的进程工具，仅加 `procps` 并用容器 init 回收子进程，未改仓库源码或测试断言。通过的镜像 ID 为 `sha256:fdd8c014fbb36666ff5def2ae3beb3514a39b6ac496af1a484c562129a11f1ae`。 |
| Linux 组件与 PTY | pi-ui `typecheck`、`build`、dry pack、主测试 341/341、兼容测试 71/71。Pi 1.6.1/1.8.0 的 `task-pad`、`task-export`、`host-viewport` 六次全通过；缺 `PI_TOOL_UI_PTY_DIR` 的三条负例明确失败。见 [Linux PTY 日志](evidence/h0-linux-pty.log)。 |
| Ghostty/tmux 主题与卡片 | Ghostty 1.4.0、tmux 3.8、`xterm-ghostty`、116×32、Pi 1.8.0 与已冻结的 Subagents H0 tarball。独立窗口实际启用 Catppuccin Mocha、透明度 0.9、Pi 用户 `catppuccin-mocha` 主题。两成员结果可辨、单框、可展开；见[折叠画面](screens/h0-ghostty-task.png)与[展开画面](screens/h0-ghostty-expanded.png)。 |
| macOS 简体拼音候选与提交 | 真实 Ghostty 中启用系统简体拼音，输入 `zhongwen` 时[系统候选框](screens/h0-ghostty-ime-candidate.png)首项为「中文」。候选框在窗口右边缘外侧仍可见。用户实际提交后，仪器读取到标题仅一次 `filter=中文`，无残留拼音、乱码或重复；两项命中源于正文含「中文」。同一环境再次按键、选词、应用得到相同结果。见[已提交截图](screens/h0-ghostty-ime-committed.png)及[终端文本](evidence/h0-ghostty-ime-committed.txt)。ASCII 注入与粘贴不计入 IME 证据。 |

补签原始工件与容器复跑脚本位于 `/private/tmp/pi-h0-signoff.n11Ozv`。H0 收口不等于 H4 签收：最终候选的完整共存、真实宿主全矩阵、安装与发布门禁仍属 H4。
