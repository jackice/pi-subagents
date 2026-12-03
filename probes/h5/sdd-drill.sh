#!/usr/bin/env bash
# H5/T73：真实用户 SDD Skill 的确定性演练。
# 使用用户目录中的 SKILL.md/agents（复制到临时 agentDir），真实 Pi TUI、真实 task/SDD 命令、
# 真实 worker 写文件与真实 reviewer 流程；模型输出由 faux provider 脚本化，不发起付费请求。
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/h5-sdd-drill-XXXXXX")"
MAIN="$ROOT/repo"; WT="$ROOT/wt"; AGENT="$ROOT/agent"; SESSIONS="$ROOT/sessions"
mkdir -p "$MAIN" "$AGENT/skills" "$AGENT/agents" "$AGENT/npm/node_modules/@jackice" "$SESSIONS"

# 真实用户 Skill 与 agents（只读复制；不修改用户目录）
rsync -a --exclude __pycache__ "$HOME/.pi/agent/skills/subagent-driven-development/" "$AGENT/skills/subagent-driven-development/"
cp "$HOME"/.pi/agent/agents/*.md "$AGENT/agents/"
# 演练使用 Skill §2 推荐的强只读审查角色（用户角色带 bash，会被并行工作区策略视为写者）。
sed -i.bak "s/^tools: read, grep, find, ls, bash$/tools: read, grep, find, ls/" "$AGENT/agents/spec-reviewer.md" "$AGENT/agents/quality-reviewer.md"
rm -f "$AGENT"/agents/*.bak
cp -R "$HOME/.pi/agent/npm/node_modules/@jackice/pi-approval-gate" "$AGENT/npm/node_modules/@jackice/"
printf '{"subagents":{"defaultModel":"faux-h5/faux-1","defaultThinking":"off"}}\n' > "$AGENT/settings.json"

# 真实 Git 仓库 + 独立 linked worktree + 已批准计划
cd "$MAIN"
git init -q .
mkdir -p docs/superpowers/plans
cat > docs/superpowers/plans/approved-plan.md <<'PLAN'
# Approved plan: sum

## Task 1: add sum

Add a `sum(a, b)` function and a node:test covering `sum(2, 3) === 5`.
PLAN
git add docs/superpowers/plans/approved-plan.md
git -c user.email=drill@example.invalid -c user.name=drill commit -qm "plan: approve sum task"
git worktree add -q -b drill "$WT" HEAD

SESSION="h5-sdd-drill-$$"
cleanup() { tmux kill-session -t "$SESSION" 2>/dev/null || true; }
trap cleanup EXIT

tmux new-session -d -s "$SESSION" -x 160 -y 45 -c "$WT" \
  env PI_CODING_AGENT_DIR="$AGENT" PI_CODING_AGENT_SESSION_DIR="$SESSIONS" PI_OFFLINE=1 TERM=xterm-256color \
  PI_SUBAGENTS_TEST_HOOKS=1 PI_SUBAGENTS_TEST_PROVIDER_MODULE="$REPO/probes/h5/sdd-faux-provider.mjs" \
  pi --no-extensions -e "$REPO/probes/h5/sdd-main-provider.mjs" -e "$REPO/bundle/index.js" \
  --no-prompt-templates --no-themes --no-context-files --no-mcp \
  --tui-mode regular --model faux-h5/faux-1

send() { tmux send-keys -t "$SESSION" "$1" 2>/dev/null || true; }
enter() { tmux send-keys -t "$SESSION" Enter 2>/dev/null || true; }
wait_for() { # pattern, seconds
  for _ in $(seq 1 $(( $2 * 4 ))); do
    tmux capture-pane -p -t "$SESSION" 2>/dev/null | grep -q "$1" && return 0
    sleep 0.25
  done
  return 1
}

wait_for 'faux-1' 30
send "/subagents sdd init drill --worktree $WT"; enter
sleep 1
send "/subagents sdd bind drill implement-r1 worker"; enter
sleep 0.5
send "/subagents sdd bind drill spec-r1 spec-reviewer"; enter
sleep 0.5
send "/subagents sdd bind drill quality-r1 quality-reviewer"; enter

for _ in $(seq 1 80); do
  if [ -f "$WT/.pi/sdd/drill/bindings.json" ] && grep -q 'quality-r1' "$WT/.pi/sdd/drill/bindings.json" 2>/dev/null; then break; fi
  sleep 0.25
done
sleep 1
send 'Follow the subagent-driven-development skill for the approved plan.'; enter
wait_for 'SDD_DRILL_DONE' 120 || true
sleep 1
tmux capture-pane -p -t "$SESSION" -S -300 > "$ROOT/screen.txt"

# 复用已成功的 spec 节点（真实 slash command；零重执行）
SPEC_RUN=$(node -e "const d=require('$WT/.pi/sdd/drill/dispatched.json'); process.stdout.write(d['spec-r1'].runId)")
SPEC_ATTEMPT=$(node -e "const d=require('$WT/.pi/sdd/drill/dispatched.json'); process.stdout.write(d['spec-r1'].attemptId)")
send "/subagents sdd reuse drill spec-r1 $SPEC_RUN $SPEC_ATTEMPT"; enter
for _ in $(seq 1 80); do [ -f "$WT/.pi/sdd/drill/reuse.json" ] && break; sleep 0.25; done
sleep 0.5

# 同一节点再次派发必须被拒
send 'Try dispatching implement-r1 again.'; enter
wait_for 'SDD_REDISPATCH_REJECTED' 30 || true
sleep 1
tmux capture-pane -p -t "$SESSION" -S -300 > "$ROOT/screen.txt"
send '/quit'; enter 2>/dev/null || true
sleep 1

TEST_OUTPUT="$ROOT/test.txt"
set +e
(cd "$WT" && node --test sum.test.mjs) > "$TEST_OUTPUT" 2>&1
TEST_CODE=$?
set -e
cat > "$ROOT/result.json" <<JSON
{"root":"$ROOT","worktree":"$WT","testExit":$TEST_CODE,"screen":"$ROOT/screen.txt"}
JSON
cat "$ROOT/result.json"
echo "--- screen tail ---"
tail -60 "$ROOT/screen.txt"
echo "--- test ---"
cat "$TEST_OUTPUT"
echo "--- sdd ---"
cat "$WT/.pi/sdd/drill/bindings.json" 2>/dev/null || true
cat "$WT/.pi/sdd/drill/dispatched.json" 2>/dev/null || true
cat "$WT/.pi/sdd/drill/reuse.json" 2>/dev/null || true
