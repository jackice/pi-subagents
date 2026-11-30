# P0-02 real cache warming / thinking

- 日期：2026-11-30
- 状态：thinking PASS；cache timer provider-limited

## Real thinking

真实 luna，requested `high`，加 HTTP dispatcher：

| 项 | 结果 |
|---|---|
| resolved | high |
| assistant text | THINK_OK |
| content types | `thinking`, `text` |
| usage | input 73 / output 27 / reasoning 18 / total 100 |
| events | thinking_start, thinking_end |

真实 provider thinking 映射 PASS。

## Cache warming timer

真实 luna，`cacheWarming: 'idle'`：

- before status：`inactive: cache lifetime unavailable`
- dispose 后：`inactive`
- 无 cache timer 可取消

结论：当前 provider 不暴露 cache lifetime，无法创建 warming timer；该项是 provider-limited，不是通过证据。

## 证据

- `real-thinking-2026-11-30.json`
- `real-cache-dispose-2026-11-30.json`
