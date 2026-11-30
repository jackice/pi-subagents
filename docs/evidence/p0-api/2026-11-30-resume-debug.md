# P0-07 cancel/wait/resume 定位

- 日期：2026-11-30
- 状态：**resume 成功；packed 包装仍待补**

## 卡点结论

之前的 packed `resume` 超时不是 cancel/wait 死锁，而是 test provider 的慢输出：

- `PI_SUBAGENTS_TEST_SLOW=1`；
- 默认 `PI_SUBAGENTS_TEST_SLOW_REPEAT=100`；
- 1 token/s，约 100s 才结束；
- 探针只等了 10/40s，于是看起来卡住。

## 修复后

设置：

```text
PI_SUBAGENTS_TEST_SLOW=1
PI_SUBAGENTS_TEST_SLOW_REPEAT=3
```

第二扩展流程：

```text
spawn slow → inspect 到 running → cancel → wait
→ resume → wait
```

结果：

| 阶段 | 状态 |
|---|---|
| spawn | ok |
| cancel | `cancelled` |
| cancel wait | `cancelled`，sessionPath 存在 |
| resume | ok，新 runId |
| resume wait | `succeeded` |
| 输出 | `SLOWSLOWSLOW` |

证据：

- `resume-debug-2026-11-30.json`
- `resume-debug-stages-2026-11-30.jsonl`
- `probes/p0-api/debug-resume-extension.mjs`

## 剩余

- 把同样流程放回 packed `p0-api-second-extension`；
- packed `reattach` 成功路径；
- listener/资源清理。
