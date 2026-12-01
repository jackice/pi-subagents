# P0-07 packed reuse / steer

- 日期：2026-12-01
- 状态：**PASS**

## 宿主修复

`host-packed.mjs` 在 `bindExtensions` 前启动 keepalive interval。之前 exit 13 的根因是：

- session_start handler 等待 facade reply；
- host 没有 active handle；
- Node 以 unsettled top-level await 退出。

keepalive 后，长等待可正常结算。

## reuse

```text
spawnMany 2 runs → wait ×2 → reuse first → wait
```

| 项 | 结果 |
|---|---|
| many | ok |
| reused | ok |
| reused 终态 | succeeded |
| reusedFrom | 原 runId/attemptId |
| output | PACKED_DONE |

## steer

```text
spawn slow → inspect running → steer → wait
```

| 项 | 结果 |
|---|---|
| state | running |
| steer accepted | true |
| 终态 | succeeded |
| output | SLOWSLOWSLOW |

test fixture 增加 `PI_SUBAGENTS_TEST_RESPONSES`，steer 后续请求可消费第二条 faux response。

证据：

- `packed-reuse-2026-12-01.json`
- `packed-steer-2026-12-01.json`
