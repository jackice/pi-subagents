# 真实 luna 1h clean abort

- 日期：2026-11-30
- 模型：`openai-codex/gpt-6-luna`
- 子代理：integrator，bash `sleep 7200`
- runId：`real-hour-clean-1796012722714`
- 窗口：3,605,093ms（约 1h）
- 采样：12 点（5min）
- parent RSS：134.5–136.6MiB
- runner RSS：152.5–168.6MiB
- abort 后 5s lease：**0**
- 残留进程：**无**
- result：`cancelled`，sessionPath 保留

这是**同一次真实模型 1h run 的 clean abort**。仍不是完整日常任务配对，但满足真实模型小时级长任务清理切片。

证据：`real-hour-clean-luna-2026-11-30.json`。
