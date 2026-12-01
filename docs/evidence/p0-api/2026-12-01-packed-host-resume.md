# P0-07 packed host resume

- 日期：2026-12-01
- 状态：**PASS（packed 第二扩展 resume）**

## 宿主

不再用 Pi TUI/print 的短生命周期宿主，改用明确的 Node host：

- SDK 1.6.1；
- 显式加载产品 `bundle/index.js`；
- 显式加载 installed `p0-api-second-extension`；
- `bindExtensions` 后保持进程存活，轮询 result 文件；
- 最长 60s。

探针：`probes/p0-api/host-packed.mjs`。

## 流程

```text
spawn slow → inspect running → cancel → wait
→ resume → wait
```

## 结果

| 阶段 | 状态 |
|---|---|
| cancel | `cancelled` |
| resume | ok |
| resume wait | `succeeded` |
| output | `SLOWSLOWSLOW` |
| error | null |

packed 第二扩展通过 `jackice:subagents:v1:*` 完成 resume，宿主没有提前退出。

## 剩余

- packed `reattach` 成功路径；
- listener/资源清理。

证据：`packed-host-resume-2026-12-01.json`
