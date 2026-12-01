# P1-01 strict compile start

- 日期：2026-12-01
- 状态：**PASS（src strict compile）**

## 已添加

- `tsconfig.json`：NodeNext、strict、ES2024、noEmit、noUncheckedIndexedAccess、exactOptionalPropertyTypes；
- devDependencies 固定：TypeScript 5.9.3、@types/node 24.19.4、SDK 1.6.1、typebox 1.4.7；
- peer 范围：`@earendil-works/pi-coding-agent >=1.6.1 <2`、`typebox >=1.0.0 <2`；
- `bun.lock`；
- `npm run typecheck`。

## 当前结果

`tsc -p tsconfig.json --noEmit`（含 tests）：**0 errors**，exit 0。

已修复：UI cast、ChildProcess spawn 原型、流式 content 联合、Buffer 泛型、state 比较、Promise.withResolvers。

原始输出：`strict-compile-2026-12-01.txt`。

## 剩余

- tests 已纳入 strict tsconfig；
- schema drift/DTO CI 未接；
- 真实 pack 待复验。
