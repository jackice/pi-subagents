# 中立安装 detached runner Gate 加载失败

- 日期：2026-11-30
- 现象：自包含 runner 启动后 ready 超时，result：
```json
{"error":"child extension load failed: [object Object]","usage":{"completeness":"unknown"}}
```
- 说明：runner 进程已 claim，但在加载 child 扩展（含 Gate）时失败；错误对象未序列化。
- 影响：active UI redraw 无法通过真实后台 run 测量；产品 `/subagents list` 仍通过，但含 Bash 的 background 子代理不可用。
- 已回滚自包含 runner 构建实验，生产包恢复为原构建。
- 下一步：序列化 extension load error，修复 neutral 安装下 Gate/peer 解析；然后重测 background ready。
