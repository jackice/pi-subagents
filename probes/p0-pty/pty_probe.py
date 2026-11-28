import fcntl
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
EXT = str(Path(__file__).resolve().parent / "probe-extension.ts")
ROOT = Path(tempfile.mkdtemp(prefix="p0pty-"))
WORK = ROOT / "work"
AGENT = ROOT / "agent"
SESSIONS = ROOT / "sessions"
CANARY = ROOT / "pty-canary"
for path in (WORK, AGENT, SESSIONS):
    path.mkdir(parents=True, exist_ok=True)

env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": str(AGENT),
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "P0_PTY_CANARY": str(CANARY),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
    "NO_COLOR": "",
})
argv = [
    PI,
    "--no-extensions",
    "-e", EXT,
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-mcp",
    "--no-session",
    "--tui-mode", "regular",
]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)

WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))
raw = bytearray()
started = time.time()
sent_shortcut = False
sent_escape = False
sent_quit = False
quit_at = None
exit_status = None

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))

while time.time() - started < 30:
    ready, _, _ = select.select([fd], [], [], 0.1)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b""
        if chunk:
            raw.extend(chunk)
    now = text_now()
    if not sent_shortcut and "P0_PTY_HUD_LINE_1" in now:
        os.write(fd, b"\x1bOQ")
        sent_shortcut = True
    if sent_shortcut and not sent_escape and "P0_PTY_OVERLAY_OPEN" in now:
        os.write(fd, b"\x1b")
        sent_escape = True
    if sent_escape and not sent_quit and (CANARY.with_suffix(".overlay-esc")).exists():
        if quit_at is None:
            quit_at = time.time() + 0.6
        elif time.time() >= quit_at:
            os.write(fd, b"/quit\r")
            sent_quit = True
    done, status = os.waitpid(pid, os.WNOHANG)
    if done == pid:
        exit_status = status
        break

if exit_status is None:
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    for _ in range(50):
        done, status = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            exit_status = status
            break
        time.sleep(0.02)

text = text_now()
result = {
    "width": WIDTH,
    "height": HEIGHT,
    "root": str(ROOT),
    "exit_status": exit_status,
    "saw_status": "P0_PTY_STATUS" in text,
    "saw_hud": "P0_PTY_HUD_LINE_1" in text,
    "saw_hud_update": "P0_PTY_HUD_UPDATED" in text,
    "saw_overlay": "P0_PTY_OVERLAY_OPEN" in text,
    "shortcut_canary": CANARY.with_suffix(".shortcut").exists(),
    "escape_canary": CANARY.with_suffix(".overlay-esc").exists(),
    "shutdown_canary": CANARY.with_suffix(".shutdown").exists(),
    "sent": {"shortcut": sent_shortcut, "escape": sent_escape, "quit": sent_quit},
    "text_tail": text[-4000:],
}
import json
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
