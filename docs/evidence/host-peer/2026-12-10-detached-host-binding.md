# Detached 后台 runner 复用当前 Pi 宿主（2026-12-10）

结论：分离安装下，旧包的 `detached-runner.js` 以 `ERR_MODULE_NOT_FOUND` 失败；修订包经 `detached-bootstrap.js` 只把 runner 的两个宿主导入锚定到当前 CLI 所在宿主，后台 ready、执行、取消、父进程重启重连在 Pi 1.6.1 / 1.8.0 / 1.9.0 上均实际通过。扩展树内没有 Pi SDK/TypeBox，宿主树内没有扩展。

## 基线

| 项 | 值 |
|---|---|
| 仓库 HEAD | `0bcd9deb43d1cb2778fbf16c44359a1d17071c18`（0.3.12） |
| 候选 tarball | `jackice-pi-subagents-0.3.13.tgz`，SHA-256 `94f4b91b5a890e007c957451ea7fe1c064646759f9779c0b8230dfe1cda1500c`（本地候选，未发布） |
| 旧包红测 tarball | `docs/hardening/ui-conformance/candidates/jackice-pi-subagents-0.3.12.tgz`，SHA-256 `5c086d03d6193a2d3a37d68aa8259456c77db068bd72bfaa36fcbe5a6c58607c` |
| 开发宿主 | `node_modules/@earendil-works/pi-coding-agent` 1.6.1；`typebox` 1.4.7 |
| 本机工具 | Node 25.9.0 / 22.23.5，Bun 1.3.14，macOS arm64 25.6.0；Linux 隔离为 `node:22-bookworm-slim`（Node 22.24.0，aarch64） |
| 分离宿主 | npm `--prefix` 独立安装 Pi 1.9.0 / 1.8.0 / 1.6.1；扩展侧 `npm install --legacy-peer-deps <tgz>` |

## 实现

| 文件 | 改动 |
|---|---|
| `src/runtime/host-binding.ts`（新增） | 从真实 `process.argv[1]` 识别宿主包、`bin.pi`、版本范围；生成/复核 `{v:1,cliRealPath,packageRoot,piVersion}`；保留退出码 78/79。 |
| `src/runtime/detached-backend.ts` | 生产 runner 改由 bootstrap 启动并写入 `hostBinding`；ready 等待同时捕获 spawn error / 早退；保留 lease、身份、清理与 reattach 判断。 |
| `src/runner/detached-bootstrap.ts`（新增） | 校验私有 manifest 与宿主绑定，推导固定 sibling runner，注册解析 hook 后动态进入旧 runner；失败不宣告 ready。 |
| `src/runner/host-resolve.ts`（新增） | 仅拦截 parentURL 为 runner 产物、specifier 为 `@earendil-works/pi-coding-agent` 与 `typebox/value` 的导入；以真实 CLI URL 调 `nextResolve`，校验 SDK 落在宿主包内。 |
| `package.json` build | 增加 `src/runner/detached-bootstrap.ts` 入口；两个 entry 都进 tarball，宿主包保持 external。 |

测试新增：`tests/unit/host-binding.test.ts`、`tests/integration/host-resolve.test.ts`、`tests/integration/detached-host-binding.test.ts`。

Linux 全量测试暴露并修复了一个 ready 竞态：子进程写完 `ready.json` 后立即退出时，`exit` 回调可能先于 25ms 轮询触发，被误判为 pre-ready 早退。现在 `exit` 先检查 ready 文件；新增“ready 后立即退出”回归测试。

## 验证

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型 | `bun run typecheck` | 通过 |
| 全量测试（macOS） | `PI_SUBAGENTS_TEST_HOOKS=1 node --test --test-concurrency=1 tests/unit/*.test.ts tests/integration/*.test.ts` | 595/595 通过（release gate 口径） |
| Node 22 宿主测试 | 同上 `node 22.23.5`，4 个新测试文件 | 8/8 通过 |
| Node 22 detached 集成 | `detached-backend.test.ts` | 6/6 通过 |
| Linux 定向测试 | 4 个宿主/detached 测试文件，Node 22.24 | 15/15 通过 |
| Linux 全量测试 | 同 mac 命令，容器内 Node 22.24 | 588 通过 / 0 失败 / 7 条件跳过（HUD PTY、busy Host、approval-gate fixture 缺失） |
| Linux release gate 脚本 | `verify-release.test.ts`（容器内装 bun 1.4.5） | 通过 |
| 构建/打包 | `bun run build` + `npm pack` | `bundle/detached-bootstrap.js`、`bundle/detached-runner.js` 均在 `package/bundle/` |

分离安装直接探针（`/tmp` 隔离根）：

| 场景 | 结果 |
|---|---|
| 旧 0.3.12 runner | `ERR_MODULE_NOT_FOUND: Cannot find package '@earendil-works/pi-coding-agent' imported from .../ext-old/.../bundle/detached-runner.js` |
| 新 bootstrap | runner 被加载，随后因故意不完整的 manifest 在 `LaunchStore` 报 `ERR_INVALID_ARG_TYPE`；无模块解析错误 |
| 扩展根放入 1.8.0 影子和坏掉的本机 TypeBox | 行为不变，仍走 1.9.0 宿主；删除影子后一致 |
| manifest 缺 `hostBinding` | 退出码 78（`HOST_BINDING_MISSING`） |
| `piVersion` 被篡改 | 退出码 79（`HOST_VERSION_MISMATCH: 1.8.0 != 1.9.0`） |
| 宿主包目录移除 | 退出码 78（`HOST_PACKAGE_MISSING`） |
| 宿主树/扩展树互查 | 扩展 `node_modules` 无 `@earendil-works`、无 `typebox`；宿主 `node_modules` 无 `@jackice` |

真实 TUI（`tests/pty/h5-detached.py`，本地 `-e` 加载候选 bundle，fake provider）：后台 ready、执行、父进程重启后重连、观察到同一 attempt，全部通过。

| 宿主 | Node | 证据 |
|---|---|---|
| 1.9.0 | 25.9.0 | `h5-detached-1.9.0.json` |
| 1.8.0 | 25.9.0 | `h5-detached-1.8.0.json` |
| 1.6.1 | 22.23.5 | `h5-detached-1.6.1.json` |

Linux 隔离重跑（同一候选 tgz，`node:22-bookworm-slim` / aarch64）：

| 宿主 | 证据 |
|---|---|
| 1.6.1 | `linux/h5-detached-1.6.1.json`、`linux/linux-pty-1.6.1.txt` |
| 1.8.0 | `linux/h5-detached-1.8.0.json`、`linux/linux-pty-1.8.0.txt` |
| 1.9.0 | `linux/h5-detached-1.9.0.json`、`linux/linux-pty-1.9.0.txt` |

Linux 直接探针：旧 runner 三个宿主都 `ERR_MODULE_NOT_FOUND`；新 bootstrap 三个宿主都解析到宿主；影子包被忽略；缺绑定 exit 78、版本篡改 exit 79。

## Pi 管理安装拓扑

用 `agentDir/npm` 作为 Pi 管理的 npm 前缀，`settings.json` 的 `packages` 指向 `npm:@jackice/pi-subagents`，候选 0.3.13 安装在该前缀内；扩展树无 `@earendil-works`、无 `typebox`。

| 宿主 | managed TUI 后端 + 重连 | 证据 |
|---|---|---|
| 1.9.0（candidate tarball 装入托管前缀） | `H5_DETACHED_PASS` | `managed/h5-detached-managed-1.9.0.json` |
| 1.8.0 | `H5_DETACHED_PASS` | 同批运行，日志保留在终端 |

`tests/pty/h5-detached.py` 新增 `H5_MANAGED_INSTALL=1` 分支：不传 `-ne`/`-e bundle`，由 settings 发现托管包，只显式加载 fake provider。直载模式参数未变。

## 发布门禁

同一候选构建链上的其他 agent commit（`67434d9`、`1bf50e4`、`0cc06aa`）已先行进入 HEAD；其中 Q11 测试改名需要同步 acceptance 清单，已在 `9a64a0f` 对齐，不改任何测试或行为。

`bun run verify:release` 通过：595/595 测试、UI 门禁 `pass=true`、automated/manual/candidates 全过、`installEligible=true`。补充 U22.postinstall 证据（`evidence/h4-postinstall.json`，Pi 管理 npm 前缀安装 0.3.13）后，`--stage postinstall` 返回 `releasePass=true`；发布后以 registry `0.3.13` 执行 `pi install npm:@jackice/pi-subagents@0.3.13`，托管前缀无嵌套宿主，`npm ls` 仅报 Pi/TypeBox peer 由宿主提供，证据刷新为 registry integrity/shasum。候选 tarball SHA `9de1e045` 与 acceptance 清单一致。

新增 `tests/integration/bundle-externals.test.ts`：发布 bundle 的外部 import 必须匹配逐项审查的白名单；新增宿主导入会直接失败，避免解析 alias 被悄悄放宽。回滚：

- `q28-rollback.py`：0.3.0 → 0.3.7 → 当前候选，旧/新 dashboard 均可读，`Q28_ROLLBACK_PASS`，证据 `rollback/q28-rollback.json`。
- `pi-workflow`：198/198；`pi-approval-gate`：typecheck + 140/140；Subagents 的 approval-gate 集成 4/4。

同一 PTY 测试换旧 0.3.12 tgz：run 在 15s 后以 `timeout waiting for .../ready.json` 失败，复现红态。

## 未完成 / 边界

- Linux 全量测试的 7 个跳过项为条件门禁（无 HUD PTY、无 busy Host、无 approval-gate 安装），不是本次修复的必测项。
- 非 Node CLI 托管的后台（Bun 编译单文件等）明确不支持，见 `docs/compatibility.md` §4。
- 未 push/tag/publish；版本已准备为 0.3.13 候选，发布仍需授权。非 Node 包装（单文件二进制）下的后台启动明确不支持并返回 `DETACHED_HOST_UNAVAILABLE`。
