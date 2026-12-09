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


## Dashboard / Inspector（最终候选，全宽 overlay）

| 尺寸 | Dashboard | Inspector |
|---|---|---|
| 64x18 | `screens/h4-dashboard-64x18.screen.txt` | `screens/h4-inspector-64x18.screen.txt` |
| 80x24 | `screens/h4-dashboard-80x24.screen.txt` | （120x32 控件日志） |
| 120x32 | `screens/h4-dashboard-controls.screen.txt` | 同文件 inspector markers |
| 240x60 | `screens/h4-dashboard-240x60.screen.txt` | `screens/h4-inspector-240x60.screen.txt` |

overlay 改为 100% 宽：左右不再露出底层文字，边框从首列开始。

## background HUD（100×34）

`screens/h4-hud-background.screen.txt`：`Subagents: 2 queued` + 两行成员；无前台卡重复。

## 查询卡

`/subagents list`、`status`、`control` 使用独立 `Agents`/`Runs`/`Control` 卡，不再渲染成 0 成员的 `Task` 执行卡。
