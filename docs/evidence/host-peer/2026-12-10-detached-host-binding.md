# Detached 后台 runner 复用当前 Pi 宿主（2026-12-10）

结论：分离安装下，旧包的 `detached-runner.js` 以 `ERR_MODULE_NOT_FOUND` 失败；修订包经 `detached-bootstrap.js` 只把 runner 的两个宿主导入锚定到当前 CLI 所在宿主，后台 ready、执行、取消、父进程重启重连在 Pi 1.6.1 / 1.8.0 / 1.9.0 上均实际通过。扩展树内没有 Pi SDK/TypeBox，宿主树内没有扩展。

## 基线

| 项 | 值 |
|---|---|
| 仓库 HEAD | `0bcd9deb43d1cb2778fbf16c44359a1d17071c18`（0.3.12） |
| 候选 tarball | `jackice-pi-subagents-0.3.12.tgz`，SHA-256 `8260a0a5a0c4ae2469e88a2433b166db70bf4c52b325098e433170cc859a07e5`（工作树修改后本地 pack，未发布） |
| 旧包红测 tarball | `docs/hardening/ui-conformance/candidates/jackice-pi-subagents-0.3.12.tgz`，SHA-256 `5c086d03d6193a2d3a37d68aa8259456c77db068bd72bfaa36fcbe5a6c58607c` |
| 开发宿主 | `node_modules/@earendil-works/pi-coding-agent` 1.6.1；`typebox` 1.4.7 |
| 本机工具 | Node 25.9.0 / 22.23.5，Bun 1.3.14，macOS arm64 25.6.0 |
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

## 验证

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型 | `bun run typecheck` | 通过 |
| 全量测试 | `PI_SUBAGENTS_TEST_HOOKS=1 node --test --test-concurrency=1 tests/unit/*.test.ts tests/integration/*.test.ts` | 591/591 通过 |
| Node 22 宿主测试 | 同上 `node 22.23.5`，4 个新测试文件 | 8/8 通过 |
| Node 22 detached 集成 | `detached-backend.test.ts` | 6/6 通过 |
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

同一 PTY 测试换旧 0.3.12 tgz：run 在 15s 后以 `timeout waiting for .../ready.json` 失败，复现红态。

## 未完成 / 边界

- Linux 隔离矩阵未跑（本机无可用 Docker）。
- 加载方式为 Pi `-e` 本地入口，不是 Pi 管理的 `pi install <path>` 安装拓扑。
- H06 的同包 release gate、Workflow/Approval Gate 关键路径与回滚未跑。
- 未改版本、未 push/tag/publish；非 Node 包装（单文件二进制）下的后台启动明确不支持并返回 `DETACHED_HOST_UNAVAILABLE`。
