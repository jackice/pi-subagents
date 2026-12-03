#!/usr/bin/env bash
# H5/T52：真实 TUI 中 TODO + Prompt + Task 卡片在本机 resize 后共存。
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
TODO="${PI_SESSION_TODO_ENTRY:-$HOME/.pi/agent/npm/node_modules/@jackice/pi-session-todo/index.ts}"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/h5-resize-todo-XXXXXX")"
WORK="$ROOT/work"; AGENT="$ROOT/agent"; SESSIONS="$ROOT/sessions"
mkdir -p "$WORK" "$AGENT" "$SESSIONS"
printf 'TOKEN_ABC\n' > "$WORK/fixture.txt"
printf '{"faux-h5":{"type":"api_key","key":"faux"}}\n' > "$AGENT/auth.json"
(cd "$WORK" && git init -q . && git add . && git -c user.email=a@b -c user.name=a commit -qm init)
SESSION="h5-resize-todo-$$"
cleanup() { tmux kill-session -t "$SESSION" 2>/dev/null || true; }
trap cleanup EXIT

tmux new-session -d -s "$SESSION" -x 120 -y 32 -c "$WORK" \
  env PI_CODING_AGENT_DIR="$AGENT" PI_CODING_AGENT_SESSION_DIR="$SESSIONS" PI_OFFLINE=1 TERM=xterm-256color \
  PI_SUBAGENTS_TEST_HOOKS=1 PI_SUBAGENTS_TEST_PROVIDER_MODULE="$REPO/tests/fixtures/detached-faux-provider.mjs" \
  PI_SUBAGENTS_TEST_OUTPUT=CHILD_DONE \
  pi --no-extensions -e "$TODO" -e "$REPO/probes/h5/todo-task-provider.mjs" -e "${PI_SUBAGENTS_EXTENSION:-$REPO/bundle/index.js}" \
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
resize() {
  tmux set-option -t "$SESSION" window-size manual 2>/dev/null || true
  tmux resize-window -t "$SESSION" -x "$1" -y "$2" 2>/dev/null || true
  sleep 1
}

wait_for 'faux-1' 30
send 'Run the resize drill.'; send Enter
wait_for '2/2 finished' 60 || wait_for 'Resize coexistence' 20 || true
sleep 1
capture 120x32.txt
send 'PROMPT_OK'; sleep 0.5; capture 120x32-prompt.txt; send C-u

resize 80 24; capture 80x24.txt
resize 40 12; capture 40x12.txt
send 'NARROW_PROMPT'; sleep 0.5; capture 40x12-prompt.txt; send C-u
resize 240 60; capture 240x60.txt
resize 120 32; capture back-120x32.txt

send '/quit'; send Enter; sleep 1
cat > "$ROOT/result.json" <<JSON
{"root":"$ROOT"}
JSON
cat "$ROOT/result.json"
for f in 120x32 120x32-prompt 80x24 40x12 40x12-prompt 240x60 back-120x32; do
  echo "--- $f ---"
  grep -nE "Resize drill|Run task card|Verify TODO|TODO|Task|2/2 finished|faux-1" "$ROOT/$f.txt" | tail -10 || true
done
