# 真实 provider dispose

- 日期：2026-11-30
- 模型：`openai-codex/gpt-6-luna`
- 场景：真实流式 prompt 800ms 后 `session.dispose()`
- 结果：
  - 事件数 6
  - dispose 后 2s 活跃资源仅 `Timeout: 1`（探针自身 timeout）
  - 无 NetSocket/TCP/TLS 残留
  - `_eventListeners` 为空
  - prompt Promise 未抛异常/未挂起为失败
- 限制：一次真实调用；未覆盖 long stream 中途 socket 强制关闭、代理/undici 连接池细节。

证据：`real-provider-dispose-2026-11-30.json`。
