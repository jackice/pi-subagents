# P0-D 最小 claim / identity / IPC / kill 探针

- 日期：2026-11-28
- 环境：Darwin arm64、Node v25.9.0
- 证据：`claim-ipc-2026-11-28.txt`、`kill-scenarios-2026-11-28.txt`
- 探针：`probes/p0-d/`
- 结论：**P0-04 仅完成最小切片，status = running；不得标记 passed。**

## 1. 已验证

### 1.1 原子 claim 与单写者

- `open(claim.json, 'wx', 0600)` 首次成功；同一路径第二次返回 `EEXIST`。
- 结论：最小 single-writer claim 可用；未引入 advisory lock 库。

### 1.2 进程身份与 stale 判定

- `identity.json` 保存 `pid` + `ps -o lstart=` 的 OS start identity + nonce。
- 子进程被 SIGKILL 后，`ps` 不再返回原 start identity；`staleDetected=true`。
- 结论：PID 单独不足以判活；PID+start identity 可识别本测试中的复用/死亡。

### 1.3 UDS 长度前缀与重连

- 4-byte big-endian 长度 + JSON；128 KiB 上限。
- hello → snapshot；subscribe → watermark；event → snapshot sequence+1。
- 断开后第二个 client 重新 hello，拿到 sequence=1 的最新 snapshot。
- 发送 `128 KiB + 1` 长度头（无 body）时服务端关闭连接，未分配超限 buffer。
- 结论：最小 wire framing、watermark 重连、oversize 拒绝可用。

### 1.4 父进程 SIGKILL

- launcher 以 `detached:true`、`stdio:'ignore'` 启动 runner；runner 写 claim/identity/ready。
- 杀死 launcher 后，runner 继续运行并写 `result.json` 与 `state=succeeded`。
- 结论：已 claim 的后台执行不依赖父进程存活（本最小模型）。

### 1.5 runner SIGKILL 与重复启动

- 杀死 runner 后 `result.json` 不存在；`state.json` 停留在 `running`。
- 用同一 manifest 再次启动：claim 已存在，runner 退出码 3，未产生结果。
- 结论：重复启动不会第二次执行；但“interrupted”对账需要额外恢复逻辑，本探针未实现。

## 2. 未验证 / 限制

- 未接入真实 Pi SDK executor、真实 admission/claim 事务、fsync 文件/目录、lock 超时与释放。
- 未实现 launch intent/claim/ready 三点崩溃、parent 重启后接管、runner 存活时的 UDS 重连。
- 未验证 controller lease/epoch、认证握手、只读 observer、命令 receipt。
- 未验证进程组/后代清理、TERM→KILL 宽限、孤儿进程、PID reuse 的实际信号安全。
- 未验证多个 runner、全局容量/队列、cleanup confirmed/unknown。
- UDS 只在同进程内测试；跨进程 endpoint 与短路径限制仅做了路径长度采样。

## 3. 后续

1. 将最小 claim/identity/UDS 接入 P0-C executor 与真实 SDK session。
2. 实现并测试 admission/claim/result 事务与 launch intent 崩溃窗口。
3. 实现 controller 握手/lease/epoch 与 live reconnect。
4. 再验证 TERM/KILL 后代清理与 interrupted 对账。
