# Dashboard 自定义颜色与排序

- 日期：2026-11-28
- 范围：`subagents.ui.dashboard`
- 状态：可用

## 配置

```json
{
  "subagents": {
    "ui": {
      "dashboard": {
        "sort": "state",
        "colors": {
          "succeeded": "success",
          "failed": "error",
          "running": "info",
          "queued": "muted"
        }
      }
    }
  }
}
```

| 字段 | 值 | 默认 |
|---|---|---|
| `sort` | `time` / `agent` / `state` | `time` |
| `colors.<state>` | `success` / `error` / `warning` / `info` / `muted` / `accent` / `text` | 见下 |

默认颜色：

| state | color |
|---|---|
| succeeded | success |
| failed | error |
| cancelled | muted |
| interrupted | warning |
| cancelling | warning |
| running | info |
| starting | info |
| queued | muted |

## 交互

| 键 | 行为 |
|---|---|
| `o` | 循环 `time → agent → state`，选中回到顶部 |
| 其余 | 导航/filter/cancel/steer 不变 |

`time` 保持 runtime 的倒序（最新在前）；`agent` 按 agentId 升序、同 agent 按时间倒序；`state` 按 running/starting/queued/cancelling/终态排序。

## 验证

| 检查 | 结果 |
|---|---|
| 配置读取单测 | PASS，global/canonical、非法颜色回退 |
| dashboard 颜色/排序单测 | PASS，row fg + `o` 切换 |
| 真实 dashboard PTY | PASS，渲染/关闭/退出 0 |
| 全量测试 | **121/121 pass** |
| 生产包 | 44.9 KB；`subagent tool: active` |

证据：

- `dashboard-colors-tests-2026-11-28.txt`
- `real-dashboard-pty-2026-11-28.json`
- `../p0-pack/2026-11-28-dashboard-colors-install-pty.json`

## 限制

- 颜色只使用 Theme token，不支持任意 ANSI/hex。
- 左栏整行着色；右栏不跟随状态颜色。
- 无鼠标排序/列头。
