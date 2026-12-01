# Detached runner test-provider injection

- 日期：2026-12-01
- 状态：**PASS（注入与 resume 调试路径）；packed 仍待复验**

## 问题

真实 auth 存在时，test provider 没有稳定覆盖 `openai-codex`。

## 修复

- `startDetachedRun` 读取 `PI_SUBAGENTS_TEST_MODEL`，在写 manifest 时直接使用 test provider/model；
- manifest 增加 `testProviderModule`；
- `detached-runner` 优先使用 `manifest.testProviderModule`，不再依赖环境变量传递。

## 验证

使用调试扩展 + 显式注入：

```text
spawn slow → inspect running → cancel → wait
→ resume → wait
```

结果：

| 阶段 | 状态 |
|---|---|
| cancel | `cancelled` |
| resume | ok |
| resume wait | `succeeded` |
| 输出 | `SLOWSLOWSLOW` |

manifest 实际记录：

```text
model.provider = faux-detached-test
model.id = faux-1
testProviderModule = .../detached-faux-provider.mjs
```

## 仍未闭合

packed 第二扩展复跑仍出现：

```text
Provider is not configured: openai-codex
```

虽然 manifest 已是 test provider；需要继续查 packed 路径是否加载了不同 bundle/旧 runner。

## 测试

- `npm test` 132/132 pass；
- `bun run build` 成功。
