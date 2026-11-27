# P0-A 原始证据索引

- 日期：2026-11-27
- 主机：Darwin 25.6.0 arm64
- 目的：P0-01/P0-A 的可复现命令与结果摘要。所有路径为采集时实际值；不包含凭据、token 或会话正文。

## 1. 运行时与安装

```bash
uname -ms              # Darwin arm64
node -v                # v25.9.0
bun -v                 # 1.3.14
which pi               # /tmp/pi160/node_modules/.bin/pi
/tmp/pi160/node_modules/.bin/pi --version   # 1.6.0
/Users/jackice/.bun/bin/pi --version        # 1.6.1
npm view @earendil-works/pi-coding-agent version   # 1.6.1
```

`$PATH` 首段为 `/tmp/pi160/node_modules/.bin`，因此默认 `pi` 是 1.6.0；1.6.1 位于 Bun global。详见 `docs/compatibility.md` §2。

## 2. 已装 pi-subagents

```bash
readlink -f ~/.pi/agent/npm/node_modules/pi-subagents
jq '{name,version,license,exports,peerDependencies}' \
  ~/.pi/agent/npm/node_modules/pi-subagents/package.json
npm view pi-subagents@0.90.0 gitHead dist.integrity
cat ~/.pi/agent/pi-subagents/last-seen-version.json
```

结果：0.90.0、MIT、gitHead `f8248a7d0851df3dec8313764bd0be89d261003d`、integrity `sha512-C8fc4uXluFCiE9GhTlepSeYPOCZ44v4DfUMa8KTy7DS/6YKGay+ap96d7BzenlkUlM17dnlLUtbB5DlDJOMJ5Q==`；`last-seen-version.json` 为 0.90.0。

## 3. 用户配置与角色

```bash
jq '.subagents' ~/.pi/agent/settings.json
ls -la ~/.pi/agent/agents
shasum -a 256 ~/.pi/agent/settings.json ~/.pi/agent/agents/*.md
```

结果：

- `agentOverrides` 10 项：reviewer、evidence-auditor、oracle、architect、planner、worker、tester、spec-reviewer、quality-reviewer、integrator。
- 用户 agents 文件 7 个，与 override 角色中的 7 个重叠；其余 3 个来自包内置定义。
- `modelScope.enforce=true`、`strict=true`，10 个角色均有精确 `allow` 列表。
- 无项目级 `.pi/agents`；未发现项目 settings 覆盖 `subagents`。

## 4. SDD / workflow 测试

```bash
node --test ~/.pi/agent/skills/subagent-driven-development/tests/workflow.test.mjs
```

结果：`tests 14 / pass 14 / fail 0`，duration 36.68ms。原始输出：`docs/evidence/p0-a/sdd-workflow-test-2026-11-27.txt`。

该测试只覆盖 `workflows/task.js` 的判定逻辑，不证明真实模型、SDK、工作树或 Gate 行为。

## 4.1 SDD helper 单元测试与配置检查

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s pi/.pi/agent/skills/subagent-driven-development/tests -p 'test_*.py'
node pi/.pi/agent/skills/subagent-driven-development/scripts/check-config.mjs
```

结果：

- helper 单元测试 **10 tests OK**（1.65s），原始输出 `docs/evidence/p0-a/sdd-helper-unittest-2026-11-27.txt`。
- `check-config.mjs` 输出 `scope: consistent`，识别 10 个角色；提示“受信项目 modelScope 可整体替换用户 scope，未列角色不受角色规则约束”。原始输出 `docs/evidence/p0-a/sdd-check-config-2026-11-27.txt`。
- 本机 `python3` 包装器不接受 `-V`，因此解释器版本未记录；不伪造版本。

## 5. 真实 subagent 调用统计

解析 `~/.pi/agent/sessions/**/*.jsonl`，只统计结构化 tool call（`name == "subagent"`），不统计引用文本：

```text
total tool calls 378, files 36
actions: run 229, workflow 44, status 36, resume 25, steer 13, list 10,
         guide 7, models 5, stop 2, doctor 2, kill/dismiss/interrupt/
         watchdog.check/lane.status 各 1
explicit agent: reviewer 200, worker 28, delegate 2, code-reviewer 1
fields: async 116, workflow 44, worktree 30, args 18, options 15, context 1
```

注意：该统计来自本机历史会话，包含跨项目使用；不能替代 R1 用户签收。

## 6. 未执行项

- `createAgentSession` / `DefaultResourceLoader` / `bindExtensions` 真实探针；
- 单前台/单 detached executor pack 启动；
- UDS/锁/claim/identity；
- Gate headless 与危险命令 spawn 计数；
- PTY 实时 UI；
- A/C/D 性能与可靠性基线；
- 真实模型调用（未获付费授权）。

这些全部保持 pending，不得以本文档标记通过。
