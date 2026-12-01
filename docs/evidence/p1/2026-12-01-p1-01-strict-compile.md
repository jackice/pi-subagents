# P1-01 strict compile start

- 日期：2026-12-01
- 状态：**running**

## 已添加

- `tsconfig.json`：NodeNext、strict、ES2024、noEmit；
- `typescript@5.9.3`、`@types/node@24`；
- `bun.lock`；
- `npm run typecheck`。

## 当前结果

`tsc -p tsconfig.json --noEmit` 仍有 **24** 个 src 错误。

主要类别：

- UI 适配接口不匹配（`ExtensionUIContext` vs `InspectorUi`/`DashboardUi`）；
- `ChildProcess.prototype.spawn` 类型缺失；
- 流式消息 content 联合类型；
- `Buffer<ArrayBufferLike>` 与 `Buffer<ArrayBuffer>`；
- subagent state 比较被 TS 判为无重叠。

原始输出：`strict-compile-2026-12-01.txt`。

## 下一步

逐项收窄类型，再纳入 CI；当前 P1-01 不能通过。
