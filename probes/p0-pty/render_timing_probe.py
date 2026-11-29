import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import sys
import tempfile
import termios
import time
from pathlib import Path

PI = os.environ.get("PI_BIN") or os.path.expanduser("~/.bun/bin/pi")
AGENT_DIR = os.environ.get("PI_SUBAGENTS_TEST_AGENT_DIR") or os.path.expanduser("~/.pi/agent")
WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40
EXT = str(Path(__file__).resolve().parent / "render-timing-extension.ts")

ROOT = Path(tempfile.mkdtemp(prefix="p0-render-timing-"))
WORK = ROOT / "work"
SESSIONS = ROOT / "sessions"
WORK.mkdir(parents=True)
SESSIONS.mkdir(parents=True)
LOG = ROOT / "render.jsonl"
env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": AGENT_DIR,
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "PI_RENDER_LOG": str(LOG),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
})
argv = [
    PI, "--no-extensions", "-e", EXT, "--no-skills", "--no-prompt-templates", "--no-themes",
    "--no-context-files", "--no-mcp", "--no-session", "--tui-mode", "regular",
    "--model", "openai-codex/gpt-6-luna",
]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
started = time.time()
sent = {"open": False, "close": False, "quit": False}
while time.time() - started < 30:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            raw.extend(os.read(fd, 65536))
        except OSError:
            pass
    text = ANSI.sub("", raw.decode("utf-8", "replace"))
    if not sent["open"] and "gpt-6-luna" in text:
        time.sleep(1.0)
        os.write(fd, b"/render-perf\r")
        sent["open"] = True
    if sent["open"] and not sent["close"]:
        time.sleep(2.0)
        os.write(fd, b"\x1b")
        sent["close"] = True
    if sent["close"] and not sent["quit"]:
        time.sleep(0.3)
        os.write(fd, b"/quit\r")
        sent["quit"] = True
    done, status = os.waitpid(pid, os.WNOHANG)
    if done == pid:
        break
try:
    os.kill(pid, signal.SIGKILL)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
rows = []
if LOG.exists():
    for line in LOG.read_text().splitlines():
        try:
            rows.append(json.loads(line))
        except ValueError:
            pass
card = sorted(row["cardMs"] for row in rows)
inspector = sorted(row["inspectorMs"] for row in rows)
def p95(values):
    if not values:
        return None
    return values[max(0, min(len(values) - 1, (len(values) * 95 + 99) // 100 - 1))]
print(json.dumps({
    "samples": len(rows),
    "width": WIDTH,
    "height": HEIGHT,
    "cardP95Ms": p95(card),
    "inspectorP95Ms": p95(inspector),
    "cardMaxMs": card[-1] if card else None,
    "inspectorMaxMs": inspector[-1] if inspector else None,
    "rows": rows[:10],
}, indent=2))
