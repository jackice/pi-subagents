# pi-subagents H3 实施计划

> 执行依据：`dotfiles/docs/pi-subagents/pi-subagents-ui-conformance-plan-v1.1.md` §6 与 U14–U18；H1/H2 结论见同目录 `h1.md`、`h2.md`。

**目标：** 单源 observation 驱动四视图；前台批次按成员实时刷新，终态 usage 覆盖 live 观测；HUD/Dashboard/Inspector 只在需要时保留一个计时器，关闭或终态即释放。

**边界：** 不改 Facade v2、持久化 schema、runner 协议；不为 metrics 写盘，不新增模型请求；不进入 H4 发布门禁。

- [x] `SubagentService.subscribeAttempts/subscribeAllAttempts`：先快照后事件、按 exact ref 过滤、listener 异常隔离、可取消。
- [x] 前台 `runBatch`：已准入成员立即观察，任一成员终态立即更新对应 slot；最终等待并发执行但保持 receipt 顺序；onUpdate payload 不可变。
- [x] SDK `message_end` 增量 `usageSince`（同一 baseline），终态 BackendResult.usage 权威覆盖；detached 无 usage 事件保持 partial/unknown。
- [x] HUD：每个 session epoch 注册一次、shutdown 移除一次；数据更新只 requestRender；活动时单 1s 计时器，无活动停止。
- [x] Dashboard/业务 Inspector：订阅已授权快照，100ms 合并事件；活动时单 1s elapsed 计时器，静止页面无计时器；dispose 释放订阅与计时器。
- [x] 测试：fake 事件序列覆盖倒序完成、live usage、重绘合并、注册/移除次数；真实 Pi 1.8.0 验证 HUD 与 Dashboard 实时 elapsed。
