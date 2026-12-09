## Task 40x12
exit=0
 ╭─ Task ── ✓ · 2 agents · foreground ╮
 │ ✓ SpecReview / oracle succeeded    │
 │ ✓ QualityReview / oracle succeeded │
 │ 2/2 finished · 2 succeeded         │
screen: screens/h4-task-40x12.screen.txt

## Task 64x18
exit=0
 ╭─ Task ────────────────────────── ✓ · 2 agents · foreground ╮
 │ ✓ SpecReview / oracle · succeeded                          │
 │ ✓ QualityReview / oracle · succeeded                       │
 │ 2/2 finished · 2 succeeded                                 │
screen: screens/h4-task-64x18.screen.txt

## Task 80x24
exit=0
 ╭─ Task ────────────────────────────────────────── ✓ · 2 agents · foreground ╮
 │ ✓ SpecReview / oracle · succeeded                                          │
 │ ✓ QualityReview / oracle · succeeded                                       │
 │ 2/2 finished · 2 succeeded                                                 │
screen: screens/h4-task-80x24.screen.txt

## Task 120x30
exit=0
 ╭─ Task ────────────────────────────────────────────────────────────────────────────────── ✓ · 2 agents · foreground ╮
 │ ✓ SpecReview / oracle · succeeded                                                                                  │
 │ ✓ QualityReview / oracle · succeeded                                                                               │
 │ 2/2 finished · 2 succeeded                                                                                         │
screen: screens/h4-task-120x30.screen.txt

## Task 240x60
exit=0
 ╭─ Task ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── ✓ · 2 agents · foreground ╮
 │ ✓ SpecReview / oracle · succeeded                                                                                                                                                                                                          │
 │ ✓ QualityReview / oracle · succeeded                                                                                                                                                                                                       │
 │ 2/2 finished · 2 succeeded                                                                                                                                                                                                                 │
screen: screens/h4-task-240x60.screen.txt


## Dashboard / Inspector / 命令面板（最终候选，全宽 overlay）

| 视图 | 证据 |
|---|---|
| Dashboard 64/120/240 | `screens/h4-dashboard-{64x18,controls,240x60}.screen.txt` |
| Inspector 64/120/240 | `screens/h4-inspector-{64x18,240x60}.screen.txt`、`screens/h4-inspect-120x36.screen.txt` |
| `/subagents help` / `list` / `status` / `history` | `screens/h4-{help,list,status,history}.screen.txt` |
| HUD 100×34 | `screens/h4-hud-background.screen.txt` |

`help/list/status/history/inspect` 统一为带标题、正文与底部提示的边框面板；overlay 100% 宽，从首列绘制。

## 查询卡

`task` 的 list/status/control 结果使用独立 `Agents`/`Runs`/`Control` 卡，不再渲染成 0 成员 `Task`。
