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

## 二次复核修复

- reattach 在 identity 校验后 takeover，再拉 snapshot 并订阅 UdsEventStream；
- runner 发布 running/terminal 状态事件，空历史 subscribe 也返回 snapshot；
- service.execute 的 result.error 复用 cancelled/interrupted 映射；
- createIntent 改为 O_EXCL 临时文件 + link no-clobber。

## 测试

- 全量 161/161 pass；
- tsc 0 errors；
- build 成功。

## 残余

- reattach snapshot/subscribe 已接入 service：snapshot/事件更新 state/lastTool；失败返回 unknown；
- 订阅前事件先缓冲，subscribe 时 flush；snapshot 含 lastTool/events；
- handle.close 中止 result 轮询，轮询 timer unref；
- snapshot 在 takeover 之前用旧 lease 读取；
- UdsEventStream strictStart：初始 subscribe 失败即 reject，reattach 返回 unknown；
- initialSequence 使用 snapshot.events，避免历史重放；
- applyRemoteEvent 去掉重复 onUpdate。
- runner terminal publish 移到 result 落盘之后；cancel 发布 cancelling；
- unknown 启动恢复 15×1s 后通过 `registerUnknown` 注册只读 unknown，wait/cancel/steer 明确拒绝；
- 双控制者压力用例、PID reuse 系统注入仍属 G6。
