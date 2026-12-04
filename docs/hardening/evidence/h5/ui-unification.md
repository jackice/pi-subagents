# pi-ui 统一（2026-12-04）

目标：生产只保留一份 `@jackice/pi-ui`，消除 Gate/Subagents/Tool UI/Sources/Prompt/TODO/LSP 的嵌套副本。

## 发布

| 包 | 版本 | integrity |
|---|---|---|
| pi-ui | 0.10.1 | `sha512-7wUX8Kb0KNIsspF0e+KFik6RupQdzVorrWVI1RuGKSivXxOYVYTNCfJD8GZZEaXm9pbXmTcA8ox+cbhrI2dNBQ==` |
| pi-subagents | 0.1.2 | `sha512-La4U9ro9HAWFxNU3XAYj8eU5ydTf6kVnF3Ov97E8OqlAR2IiO4Mvq5Pu+KzJL72//EGtmYDoJ0cPJ0WGkY5VLQ==` |
| pi-tool-ui | 1.2.7 | `sha512-Mqxaumuks2tI34Ph5qZMCqtUgRXIKk4bkoMfW68o4y4SKS1bxcW2AGqqkwFZLwPYR6H4RTBAGlh77kaFH+UdSw==` |
| pi-sources | 0.1.5 | `sha512-XXannijvHzLLZMAhBEgYVNxWLaHQE0k1CHZM9w2vH8f8hUpO/0jn0pW542Napq8HIkm5w9Va1Vsnyvf1efJ9HQ==` |
| pi-prompt | 0.3.1 | `sha512-cgKVaJTKKSGDN+3zShYBBNWjyErS3/+eAV0qDWms7wFfVLXjnBGV1jduQkdOnQYsVx8zjW4SZ2vc43liKFDDtg==` |
| pi-session-todo | 0.1.3 | `sha512-48lRqmpzWpfI8uESPVVmjSrE1L9DwFO73zUWR2IddoK/fccc/fFm8GkHPFttIiHA2bDdANIidnsxqY5p9cFCMA==` |
| pi-lsp | 0.2.1 | `sha512-Ar2ICLVya/ojr9h2tr7J98BatSv/P1ux1WzN/MRk+qfTLynBvk5gPXUj5m4IBeLwahcUqDqT8ogwW6ts2jUBhw==` |

Gate 0.2.2 已依赖 `^0.10.0`；本轮只更新其余消费者。

## 生产结果

`npm ls @jackice/pi-ui --all`：

```text
@jackice/pi-ui@0.10.1
├─ Gate 0.2.2        deduped
├─ pi-ask 0.1.0      deduped
├─ pi-dap 0.5.0      deduped
├─ pi-lsp 0.2.1      deduped
├─ pi-prompt 0.3.1   deduped
├─ pi-session-todo 0.1.3 deduped
├─ pi-sources 0.1.5  deduped
├─ pi-subagents 0.1.2 deduped
└─ pi-tool-ui 1.2.7  deduped
```

`find node_modules/@jackice -path '*/node_modules/@jackice/pi-ui/package.json'` 为空，无嵌套副本。

生产备份：`/Users/jackice/.pi/agent/backups/ui-unify-20261204-113813/`。

## 验证

- pi-subagents：327/327（Node 25 + Node 22，pi-ui 0.10）。
- pi-tool-ui：typecheck/build；111 tests pass。
- pi-sources：typecheck/build；68 tests pass。
- pi-prompt：typecheck；135 tests pass。
- pi-session-todo：typecheck；35 tests pass。
- pi-lsp：typecheck/build；165 tests pass。
- Gate 0.2.2：130 tests pass。
- 生产工具快照：`errors=[]`、`hasTask=true`、`hasSubagent=false`，`task` 来自生产 bundle。
- 生产 TUI：`/subagents` Usage 正常，`/quit` 正常。
