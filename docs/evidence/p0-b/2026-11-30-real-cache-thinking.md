# P0-02 cache warming timer / real thinking

- 日期：2026-11-30
- 状态：**blocked**，不是通过证据

## Cache warming timer

真实 luna session，`SettingsManager.inMemory({ cacheWarming: 'idle' })`：

- 探针在 60s 内无输出；
- 未能读取 `cacheWarmingStatus`；
- 无法证明 timer 被创建/取消。

结论：cache warming timer 在真实 provider 下不可用或探针端点有问题；记录 blocked，不伪造通过。

## Real thinking mapping

真实 luna，requested `high`：

| 项 | 结果 |
|---|---|
| resolved | high |
| supportsThinking | true |
| available | off…max |
| assistant content | 空 |
| usage | 0/0 |
| thinking events | 无 |

prompt 67s 后 assistant 为空，未获得真实 provider 的 thinking 内容/usage；不能证明真实 thinking 映射。

## 已通过

- 真实 provider dispose：无 socket 残留；
- faux dispose/thinking 切片：listener 清理、requested/resolved/effective 可见。

证据：

- `real-thinking-2026-11-30.json`
- `real-provider-dispose-2026-11-30.json`
