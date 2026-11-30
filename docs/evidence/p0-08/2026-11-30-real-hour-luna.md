# 真实 luna 1h+ 运行

- 日期：2026-11-30
- 模型：`openai-codex/gpt-6-luna`
- 子代理：integrator，bash `sleep 3600`
- 采样：9 点，最后 4,001,086ms（约 1h6m）
- parent RSS：约 136MiB
- runner RSS：约 154–170MiB
- 活跃 lease：44（包含历史 stale lease 计数，脚本未按 run 过滤）
- 结束：用户时间窗口后手动停止；**未取得 clean abort/单 run lease cleanup 证据**

结论：真实模型 background 可持续 >1h；但这不能替代“同一次真实长任务 clean abort”门禁。P0-08 仍 blocked。
