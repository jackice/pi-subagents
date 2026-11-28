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

PI = os.path.expanduser("~/.bun/bin/pi")
HERE = Path(__file__).resolve().parent
EXT = str(HERE / "subagent-extension.ts")
ROOT = Path(tempfile.mkdtemp(prefix="p0sub-pty-"))
WORK = ROOT / "work"
AGENT = ROOT / "agent"
SESSIONS = ROOT / "sessions"
CHILD = ROOT / "child"
CANARY = ROOT / "canary"
for path in (WORK, AGENT, SESSIONS, CHILD):
    path.mkdir(parents=True, exist_ok=True)

def canary(name: str) -> Path:
    return Path(f"{CANARY}.{name}")

env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": str(AGENT),
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "P0_SUBAGENT_CANARY": str(CANARY),
    "P0_SUBAGENT_ROOT": str(CHILD),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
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

WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40
pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
text_seen = []
started = time.time()
sent = {"run": False, "inspector": False, "escape": False, "quit": False}
exit_status = None
inspector_text = ""
LIVE = os.environ.get("P0_INSPECT_LIVE") == "1"

def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))

while time.time() - started < 40:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b""
        if chunk:
            raw.extend(chunk)
    text = text_now()
    for marker in ("P0_SUBAGENT_IDLE", "P0_SUBAGENT_RUNNING", "P0_SUBAGENT_TOOL_START", "P0_SUBAGENT_DONE", "P0_SUBAGENT_INSPECTOR"):
        if marker in text and marker not in text_seen:
            text_seen.append(marker)
    if not sent["run"] and "P0_SUBAGENT_IDLE" in text:
        os.write(fd, b"\x1bOS")  # F4
        sent["run"] = True
    inspect_ready = canary("tool-start-slow_probe").exists() if LIVE else canary("done").exists()
    if sent["run"] and not sent["inspector"] and inspect_ready:
        os.write(fd, b"\x1bOR")  # F3
        sent["inspector"] = True
    if sent["inspector"] and not sent["escape"] and "P0_SUBAGENT_INSPECTOR" in text:
        inspector_text = text
        os.write(fd, b"\x1b")
        sent["escape"] = True
    if sent["escape"] and not sent["quit"] and canary("inspector-esc").exists() and canary("done").exists():
        os.write(fd, b"/quit\r")
        sent["quit"] = True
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
    "markers": text_seen,
    "saw_inspector": "P0_SUBAGENT_INSPECTOR" in inspector_text,
    "inspector_contains_tool": "slow_probe" in inspector_text,
    "inspector_running": "state=running" in inspector_text,
    "inspector_done": "state=done" in inspector_text,
    "canaries": {
        name: canary(name).exists()
        for name in ("started", "done", "statement", "inspector-open", "inspector-esc", "shutdown",
                     "tool-start-slow_probe", "tool-end-slow_probe")
    },
    "sent": sent,
    "text_tail": text[-4000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
