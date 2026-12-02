---
name: writing-plans
description: Use when you have an approved spec or requirements for a multi-step task and need a concrete implementation plan before touching code.
---

# Writing Plans

## 目标

把已确认的需求拆成足够小、边界清晰、可单独验证的任务，写成可直接执行的计划。默认假设执行者对当前仓库、业务背景和测试习惯几乎没有上下文；计划必须独立、自解释、可落地。

**开始时先明确：**“我正在使用 writing-plans 技能编写实施计划。”

**计划默认保存到：**`docs/superpowers/plans/YYYY-MM-DD-<feature-name>.md`
- 用户若明确指定其他路径，以用户要求为准。

## 硬性约束

- 先读现有 spec/plan 文档；默认优先查找 `docs/superpowers/specs/` 与 `docs/superpowers/plans/`。
- 没有经过确认的 spec，或需求仍明显含糊时，不写实现计划，先停下来补充澄清。
- 如果 spec 覆盖多个彼此独立的子系统，先建议拆成多个 plan；每个 plan 必须能独立产出可运行、可验证的软件。
- 只写计划，不写实现代码，不启动实现技能。
- 遵循 DRY、YAGNI、TDD、小步提交。
- 计划必须使用精确文件路径、精确命令、精确验收，不允许模糊占位。

## 先做范围与结构检查

在拆任务前，先回答下面几个问题；如果任一项回答不上来，先补信息，不要硬写计划：

1. **输入是什么？** 来自哪个 spec、需求或 issue？
2. **输出是什么？** 最终交付物、行为变化、用户可见结果分别是什么？
3. **边界在哪？** 哪些目录/文件允许改，哪些不允许改？
4. **如何验证？** 单测、集成测试、手工验证、静态检查分别是什么？
5. **停止条件是什么？** 达到什么状态算该任务完成，出现什么情况必须停下澄清？

## 文件边界规划

在定义任务之前，先规划文件边界，并把边界写进计划。这里决定的是“改什么”和“为什么在这里改”。

- 列出将创建、修改、删除的具体文件路径。
- 为每个文件写一句职责说明：它负责什么，不负责什么。
- 优先按责任边界拆文件，而不是机械按技术层拆分。
- 能独立理解、独立测试的单元要尽量独立成文件或明确段落。
- 如果某个现有文件已经过大或职责混乱，而这次需求又必须触碰它，可以把“拆分该文件”作为计划的一部分；否则不要顺手重构。
- 如果多个任务会共享接口，先在计划里写清接口名称、输入输出、依赖顺序，避免后续任务互相猜测。

### 文件边界输出要求

在计划正文的任务列表前，增加一个 **File Structure** 或 **文件结构规划** 小节，至少包含：

- `path/to/file` — responsibility
- `path/to/test` — verifies what
- `path/to/doc` — explains what

如果某个任务不新增文件，也要明确写“仅修改以下文件”。

## 任务粒度要求

### Task 级别

一个 Task 必须是“值得单独审查与验证的一块交付”。划分标准：

- 这个任务结束后，应该有一个独立可验证的结果。
- 审查者应该可以单独否决这个任务，而不影响相邻任务的成立。
- 初始化、脚手架、配置、文档更新应尽量并入真正需要它们的任务，而不是拆成空心任务。
- 如果一个任务跨越多个无关子目标，就继续拆小。

### Step 级别

每个 Step 只做一个动作，通常是 2-5 分钟能推进的一小步。常见节奏：

1. 写失败测试
2. 运行并确认失败
3. 写最小实现
4. 运行并确认通过
5. 补充必要文档/校验
6. 提交或记录验证结果

不要把多个动作揉进同一步，例如“写实现并补测试并跑通”。

## 计划头模板

每份计划必须以如下结构开头：

```markdown
# [Feature Name] Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` 按任务执行本计划。步骤使用 checkbox（`- [ ]`）语法追踪。

**Goal:** [一句话描述要交付什么]

**Architecture:** [2-3 句说明总体做法与边界]

**Tech Stack:** [涉及的关键技术、库、工具]

## Global Constraints

- [从 spec 精确抄写的全局约束 1]
- [从 spec 精确抄写的全局约束 2]
- [命名、依赖、平台、文案或兼容性要求]

## 文件结构规划

- `exact/path/to/file` — [职责]
- `exact/path/to/test-file` — [覆盖的验证点]
- `exact/path/to/doc` — [相关说明]

---
```

## 任务结构模板

````markdown
### Task N: [明确的交付名]

**Goal:** [这个任务完成后可验证的结果]

**Files:**
- Create: `exact/path/to/new-file`
- Modify: `exact/path/to/existing-file`
- Delete: `exact/path/to/remove-file`（仅在 spec 明确需要时）
- Test: `exact/path/to/test-file`

**Boundaries:**
- Allowed to change: `exact/path/a`, `exact/path/b`
- Must not change: `exact/path/c`, `other/subsystem/**`

**Interfaces:**
- Consumes: [依赖前置任务的具体接口、命令、数据结构]
- Produces: [提供给后续任务的具体函数、组件、命令、文件格式]

**Acceptance:**
- [可观察结果 1]
- [测试/命令结果 2]
- [范围约束 3]

**Stop If:**
- [发现 spec 与代码现实冲突]
- [需要跨出当前文件边界]
- [缺少关键输入，无法安全继续]

- [ ] **Step 1: 写失败测试**
  - Test file: `exact/path/to/test-file`
  - Add test case: [写出具体测试名称、输入、期望输出]

- [ ] **Step 2: 运行测试并确认失败**
  - Run: `exact command`
  - Expect: [精确失败信号]

- [ ] **Step 3: 写最小实现**
  - Change: `exact/path/to/file`
  - Implement: [具体函数/组件/配置项名称]

- [ ] **Step 4: 运行针对性验证并确认通过**
  - Run: `exact command`
  - Expect: [精确通过信号]

- [ ] **Step 5: 执行必要的收口检查**
  - Run: `exact command`
  - Expect: [lint/typecheck/format/check 的结果]

- [ ] **Step 6: 记录验证并准备提交**
  - Record: [需要保存的输出、说明或 diff 范围]
````

## 禁止占位与模糊描述

以下内容都属于计划失败，不能出现：

- `TODO`、`TBD`、`后续补充`、`类似上面`
- “加上适当的错误处理”但不写清处理点
- “写一些测试”但不写清测试文件、场景或命令
- “按现有模式实现”但不说明具体参考文件
- 未在任何任务定义过却在后续直接引用的类型、函数、命令或文件
- 没有写出边界就要求“顺手调整”“顺便重构”

## 停止条件与升级规则

出现以下情况时，不继续扩写计划，先停下来说明问题：

- 当前 spec 实际上包含多个独立工程或多个发布单元。
- 关键验收标准缺失，无法判断任务是否完成。
- 需要修改的文件边界与用户/上游约束冲突。
- 发现现有代码结构与 spec 假设明显不符，导致原计划不可执行。
- 某个任务无法被拆成独立可验证的结果。

## 自检清单

计划写完后，必须自己做一次快速复核：

1. **Spec 覆盖检查**：spec 的每个要求都能指向某个任务。
2. **边界检查**：每个任务都写清了允许修改和禁止修改的范围。
3. **占位检查**：全文没有 TODO、模糊指令、空泛步骤。
4. **接口一致性检查**：前后任务引用的名称、路径、类型一致。
5. **可执行性检查**：执行者只看该计划也不会卡在“下一步要改哪儿”。
6. **粒度检查**：Task 是独立交付，Step 是单一动作，没有过粗或过细。

发现问题就直接内联修正，不要把问题留给执行阶段。

## 完成后的交接

保存计划后，给出两个执行选项：

1. `subagent-driven-development` —— 每个任务独立执行并做双重审查（唯一推荐方式）

可直接使用如下话术：

> “Plan complete and saved to `docs/superpowers/plans/<filename>.md`。使用 `subagent-driven-development` 执行此计划。”
