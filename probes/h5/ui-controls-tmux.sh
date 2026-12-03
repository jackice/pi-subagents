#!/usr/bin/env bash
# H5/T52：真实 packed TUI 中验证展开详情、Dashboard 与 Inspector 键盘操作。
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/h5-ui-controls-XXXXXX")"
WORK="$ROOT/work"; AGENT="$ROOT/agent"; SESSIONS="$ROOT/sessions"
mkdir -p "$WORK" "$AGENT" "$SESSIONS"
printf 'TOKEN_ABC\n' > "$WORK/fixture.txt"
printf '{"faux-h5":{"type":"api_key","key":"faux"}}\n' > "$AGENT/auth.json"
(cd "$WORK" && git init -q . && git add . && git -c user.email=a@b -c user.name=a commit -qm init)
SESSION="h5-ui-controls-$$"
cleanup() { tmux kill-session -t "$SESSION" 2>/dev/null || true; }
trap cleanup EXIT

tmux new-session -d -s "$SESSION" -x 120 -y 32 -c "$WORK" \
  env PI_CODING_AGENT_DIR="$AGENT" PI_CODING_AGENT_SESSION_DIR="$SESSIONS" PI_OFFLINE=1 TERM=xterm-256color \
  PI_H5_MODE=foreground PI_SUBAGENTS_TEST_HOOKS=1 \
  PI_SUBAGENTS_TEST_PROVIDER_MODULE="$REPO/tests/fixtures/detached-faux-provider.mjs" \
  PI_SUBAGENTS_TEST_OUTPUT=CHILD_DONE \
  pi --no-extensions -e "$REPO/probes/h5/faux-task-extension.mjs" -e "${PI_SUBAGENTS_EXTENSION:-$REPO/bundle/index.js}" \
  --no-prompt-templates --no-themes --no-context-files --no-mcp \
  --tui-mode regular --model faux-h5/faux-1

send() { tmux send-keys -t "$SESSION" "$@" 2>/dev/null || true; }
capture() { tmux capture-pane -p -t "$SESSION" -S -300 > "$ROOT/$1" 2>/dev/null || true; }
wait_for() {
  for _ in $(seq 1 $(( $2 * 4 ))); do
    tmux capture-pane -p -t "$SESSION" 2>/dev/null | grep -q "$1" && return 0
    sleep 0.25
  done
  return 1
}

wait_for 'faux-1' 30
send 'Run the task tool now.'; send Enter
wait_for '2/2 finished' 60 || true
sleep 1
capture base.txt

# 展开/收起详情（Pi 的 ctrl+o）
send C-o; sleep 1; capture expanded.txt
send C-o; sleep 0.5

# Dashboard：打开、移动选择、切换 pane、搜索、关闭
send '/subagents dashboard'; send Enter
wait_for 'Runs' 15 || wait_for 'Subagents' 5 || true
sleep 0.5
capture dashboard.txt
send Down; send Down; send Tab; send '/'; send 'oracle'; send Enter; sleep 0.5
capture dashboard-search.txt
send Escape; send Escape
for _ in $(seq 1 40); do tmux capture-pane -p -t "$SESSION" 2>/dev/null | grep -q 'Subagents dashboard' || break; sleep 0.25; done

# Inspector（run history）：打开、滚动、搜索、关闭
send '/subagents history'; send Enter
wait_for 'Run history' 15 || wait_for 'history' 5 || true
sleep 0.5
capture inspector.txt
send Down; send '/'; send 'oracle'; send Enter; sleep 0.5
capture inspector-search.txt
send Escape; send Escape
for _ in $(seq 1 40); do tmux capture-pane -p -t "$SESSION" 2>/dev/null | grep -q 'Run history' || break; sleep 0.25; done

send '/quit'; send Enter; sleep 1
cat > "$ROOT/result.json" <<JSON
{"root":"$ROOT"}
JSON
cat "$ROOT/result.json"
for f in base expanded dashboard dashboard-search inspector inspector-search; do
  echo "--- $f markers ---"
  grep -nE "Task|runId|attemptId|Runs|Selected|Filter|Run history|Search:|oracle|worker|↑|Esc" "$ROOT/$f.txt" | tail -8 || true
done
