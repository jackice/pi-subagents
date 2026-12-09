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


## Dashboard / Inspector（真实 Pi 1.8.0，候选 tarball）

| 尺寸 | Dashboard | Inspector |
|---|---|---|
| 64x18 | `screens/h4-dashboard-64x18.screen.txt` | `screens/h4-inspector-64x18.screen.txt` |
| 80x24 | `screens/h4-dashboard-80x24.screen.txt` | （120x32 控件日志覆盖同一分区详情） |
| 120x32 | `screens/h4-dashboard-controls.screen.txt`（过滤/Tab/详情） | 同文件 inspector markers |
| 240x60 | `screens/h4-dashboard-240x60.screen.txt` | `screens/h4-inspector-240x60.screen.txt` |

观察：双栏按宽高预算渲染，窄屏单栏；详情为 Task/Execution/Result/Details 分区，显示精确 `runId/attemptId`；`/` 过滤与 `Tab` 焦点保持选中 ref；无 raw DTO 默认视图。

## background HUD（真实 Pi 1.8.0，100×34）

`screens/h4-hud-background.screen.txt`：`Subagents: 2 running` + 两行成员，无前台卡重复、无 TODO/Prompt 占位。

## 视觉签收状态

- tmux 文本矩阵、pad 8 组合、HTML 导出：PASS，证据与候选 SHA 绑定。
- Ghostty + Catppuccin 真实窗口截图与中文 IME 候选：**PENDING**（本次未在 GUI 会话执行；`screens/h4-ghostty-task.png` 缺失）。因此 `installEligible=false`，不启动生产安装。
