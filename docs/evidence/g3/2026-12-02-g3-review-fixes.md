# G3 复审修复

- 日期：2026-12-02
- 状态：待复核

## 已修

- detached-runner 增加 `hello`/`snapshot`/`subscribe`，维护 sequence/history/subscribers 与 gap/snapshot/replay。
- reattach 时通过 `ControllerLeaseStore.acquire({takeover:true})` 提升 epoch，旧控制器失效。
- detached result adoption 正确映射 `cancelled`/`interrupted`，并保留 `structured`。
- facade `cancel`/`steer` 走 owner-check 的 `run()`。
- `createIntent` 改为 `wx` 独占创建，关闭并发双 spawn 窗口。
- `reattach` 对 service 已在管理的 run 直接拒绝。
- unknown reattach 在启动恢复中做有限重试。
- usage 缺失时不再写 `modelRequests: 0`。

## 测试

- 全量 161/161 pass；
- tsc 0 errors；
- build 成功。

## 残余

- reattach 尚未把 UdsEventStream 暴露给 HUD/Inspector，仅 runner 端支持 subscribe；
- 双控制者压力用例、PID reuse 系统注入仍属 G6。
