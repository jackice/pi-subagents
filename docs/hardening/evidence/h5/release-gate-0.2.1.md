# npm 发布 @jackice/pi-approval-gate 0.2.1（2026-12-03）

| 项 | 值 |
|---|---|
| 包 | `@jackice/pi-approval-gate@0.2.1` |
| dist-tag | `latest` |
| 仓库提交 | `b49d8320729bd07213833505968dbe1cffb2c3aa`（develop，已推送） |
| tarball | `https://registry.npmjs.org/@jackice/pi-approval-gate/-/pi-approval-gate-0.2.1.tgz` |
| sha256（本地 pack） | `372782710786d2027763b3a490b0e6138ddf02874d1fd9edf66e5db5250469c9` |
| integrity | `sha512-378fKvv8WOvdTOjuQWkIh0TPz91tkR7aUCRorO71m2ewvuczi4QCRoeqSkYZdWMvl9gD2a5r8/LOCfQBfQ16Jw==` |

包含 `c9d6bc9`：`prompt` 判决在非 TUI / 无 UI 上下文于 `gate.request` 前直接 deny；
删除 `PI_SUBAGENT_CHILD` 全局环境判据。

发布前：`npm run typecheck` + `vitest run` → 130/130 pass。
