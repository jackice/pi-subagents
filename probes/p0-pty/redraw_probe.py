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

ROOT = Path(tempfile.mkdtemp(prefix="p0-redraw-"))
WORK = ROOT / "work"
SESSIONS = ROOT / "sessions"
WORK.mkdir(parents=True)
SESSIONS.mkdir(parents=True)
env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": AGENT_DIR,
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
})
argv = [
    PI, "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files",
    "--no-mcp", "--no-session", "--tui-mode", "regular",
]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
FRAME = b"\x1b[?2026h"
raw = bytearray()
started = time.time()
sent = {"ready": False, "idle": False, "dashboard": False, "close": False, "quit": False}
phase = "startup"
idle_frames = 0
dash_frames = 0
open_at = None
first_frame_ms = None


def drain(timeout: float) -> bytes:
    out = bytearray()
    end = time.time() + timeout
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.02)
        if ready:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if chunk:
                out.extend(chunk)
                raw.extend(chunk)
    return bytes(out)


while time.time() - started < 45:
    chunk = drain(0.05)
    text = ANSI.sub("", raw.decode("utf-8", "replace"))
    if not sent["ready"] and "gpt-6-luna" in text:
        sent["ready"] = True
        time.sleep(1.0)
        phase = "idle"
        idle_start = time.monotonic()
    if sent["ready"] and not sent["idle"] and time.monotonic() - idle_start >= 5:
        sent["idle"] = True
        os.write(fd, b"/subagents dashboard\r")
        open_at = time.monotonic()
        phase = "dashboard"
    if sent["idle"] and not sent["dashboard"] and time.monotonic() - open_at >= 5:
        sent["dashboard"] = True
        os.write(fd, b"q")
        phase = "close"
    if sent["dashboard"] and not sent["quit"]:
        time.sleep(0.3)
        os.write(fd, b"/quit\r")
        sent["quit"] = True
    if phase == "idle":
        idle_frames = raw.count(FRAME)
    elif phase == "dashboard":
        dash_frames = raw.count(FRAME) - idle_frames
        if first_frame_ms is None and dash_frames > 0:
            first_frame_ms = round((time.monotonic() - open_at) * 1000, 1)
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
text = ANSI.sub("", raw.decode("utf-8", "replace"))
result = {
    "width": WIDTH,
    "height": HEIGHT,
    "idleFrames5s": idle_frames,
    "dashboardFrames5s": dash_frames,
    "dashboardFirstFrameMs": first_frame_ms,
    "frameMarker": FRAME.decode("ascii", "replace"),
    "sent": sent,
    "tail": text[-2000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
