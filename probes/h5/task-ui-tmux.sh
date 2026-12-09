#!/usr/bin/env bash
# H5/T72：在真实 tmux 终端里驱动 Pi TUI，捕获 Task 卡片的可见屏幕。
# 用法：probes/h5/task-ui-tmux.sh <width> <height> [extension]
set -euo pipefail
WIDTH="${1:-120}"
HEIGHT="${2:-30}"
EXT="${3:-$(cd "$(dirname "$0")/../.." && pwd)/bundle/index.js}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/h5-task-ui-XXXXXX")"
WORK="$ROOT/work"; AGENT="$ROOT/agent"; SESSIONS="$ROOT/sessions"
mkdir -p "$WORK" "$AGENT" "$SESSIONS"
printf 'TOKEN_ABC\n' > "$WORK/fixture.txt"
printf '{"faux-h5":{"type":"api_key","key":"faux"}}\n' > "$AGENT/auth.json"
(cd "$WORK" && git init -q . && git add . && git -c user.email=a@b -c user.name=a commit -qm init)
SESSION="h5-task-$$"
LOG="$ROOT/screen.txt"
cleanup() { tmux kill-session -t "$SESSION" 2>/dev/null || true; }
trap cleanup EXIT

tmux new-session -d -s "$SESSION" -x "$WIDTH" -y "$HEIGHT" \
  -c "$WORK" \
  env PI_CODING_AGENT_DIR="$AGENT" PI_CODING_AGENT_SESSION_DIR="$SESSIONS" PI_OFFLINE=1 TERM=xterm-256color PI_H5_MODE="${PI_H5_MODE:-background}" PI_H5_MEMBERS="${PI_H5_MEMBERS:-2}" PI_SUBAGENTS_TEST_HOOKS=1 PI_SUBAGENTS_TEST_PROVIDER_MODULE="${PI_SUBAGENTS_TEST_PROVIDER_MODULE:-$(cd "$HERE/../.." && pwd)/tests/fixtures/detached-faux-provider.mjs}" PI_SUBAGENTS_TEST_OUTPUT="${PI_SUBAGENTS_TEST_OUTPUT:-CHILD_DONE}" PI_SUBAGENTS_TEST_SLOW="${PI_SUBAGENTS_TEST_SLOW:-}" PI_SUBAGENTS_TEST_SLOW_REPEAT="${PI_SUBAGENTS_TEST_SLOW_REPEAT:-100}" \
  pi --no-extensions -e "$HERE/faux-task-extension.mjs" -e "$EXT" \
  --no-skills --no-prompt-templates --no-themes --no-context-files --no-mcp \
  --tui-mode regular --model faux-h5/faux-1

send_prompt() {
  tmux send-keys -t "$SESSION" 'Run the task tool now.' 2>/dev/null || true
  tmux send-keys -t "$SESSION" Enter 2>/dev/null || true
}

for _ in $(seq 1 120); do
  pane="$(tmux capture-pane -p -t "$SESSION" 2>/dev/null || true)"
  if grep -q 'faux-1' <<<"$pane"; then send_prompt; break; fi
  sleep 0.25
done
FINISHED='finished'
if [[ "${PI_H5_MEMBERS:-2}" == 1 && "${PI_H5_MODE:-background}" == foreground ]]; then
  FINISHED='succeeded|failed|interrupted|cancelled'
fi

for _ in $(seq 1 240); do
  pane="$(tmux capture-pane -p -t "$SESSION" 2>/dev/null || true)"
  if grep -Eq "$FINISHED" <<<"$pane"; then sleep "${PI_H5_WAIT:-7}"; break; fi
  sleep 0.25
done

tmux capture-pane -p -t "$SESSION" -S -200 > "$LOG"
printf '%s\n' "$ROOT"
cat "$LOG"
