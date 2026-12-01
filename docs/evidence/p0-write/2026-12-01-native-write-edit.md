# G0-Write/Bash native write/edit

- 日期：2026-12-01
- 状态：**PASS（native write/edit）**

## 场景

Pi SDK 1.6.1 + faux provider：

```text
write fixture.txt = P0_WRITE_CONTENT
edit old=P0_WRITE_CONTENT new=P0_EDIT_CONTENT
```

## 结果

| 项 | 结果 |
|---|---|
| active tools | write, edit |
| write | isError=false |
| edit | isError=false |
| final bytes | `P0_EDIT_CONTENT\n` |
| final text | `P0_NATIVE_DONE` |

探针：`probes/p0-write/native-write-edit.mjs`

## 未完成

- worktree/lease 集成未验；
- 冲突调度、同 root 冲突、自动 merge 未验。

G0-Write/Bash 仍 blocked。
