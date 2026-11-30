# P0-03 clean packed install

- 日期：2026-11-30
- 结论：**PASS（clean install 切片）**

## 环境

- 临时 app 目录，无仓库 node_modules；
- `npm pack ./probes/p0-c`；
- `npm install <tarball> @earendil-works/pi-coding-agent@1.6.1 @earendil-works/pi-ai@1.6.1`；
- 安装 124 个包；
- `node_modules/@earendil-works/pi-coding-agent` 是实际目录，不是 symlink；
- SDK 版本 1.6.1。

## 运行

`node node_modules/p0-c-probe/runner.mjs <manifest>`：

| 项 | 结果 |
|---|---|
| ready | `{ type: ready, pid }` |
| status | PASS |
| finalText | `P0C_DONE` |
| toolResult | `P0C_FIXTURE_CONTENT` |
| events | `tool_execution_start/end` |
| auth | `{}` |
| exit | 0 |

## 仍未验证

- 通过真实 Pi executable 启动；
- claim/identity/UDS/父崩溃；
- abort 与 compaction 的两路径对比；
- 真实 provider 认证。

证据：

- `clean-pack-result-2026-11-30.json`
- `clean-pack-ready-2026-11-30.json`
