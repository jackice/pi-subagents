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

PI = os.environ.get("PI_BIN") or "/tmp/pi161/node_modules/.bin/pi"
AGENT_DIR = os.path.expanduser("~/.pi/agent")
GATE = os.environ.get("GATE_INDEX") or "/Users/jackice/dev/src/github.com/jackice/pi-approval-gate/index.ts"
TIMEOUT_MS = os.environ.get("GATE_TIMEOUT_MS") or "1200"
WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40

ROOT = Path(tempfile.mkdtemp(prefix="p0-gate-timeout-"))
WORK = ROOT / "work"
SESSIONS = ROOT / "sessions"
WORK.mkdir(parents=True)
SESSIONS.mkdir(parents=True)
canary_dir = WORK / "canary-dir"
canary_dir.mkdir()
canary = canary_dir / "must-survive.txt"
spawn_marker = WORK / "SPAWN_MARKER_MUST_NOT_EXIST"
canary.write_text("USER_BASH_TIMEOUT_CANARY\n", "utf8")

env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": AGENT_DIR,
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
})
argv = [
    PI, "--no-extensions", "-e", GATE,
    "--approval-timeout-ms", TIMEOUT_MS,
    "--model", "openai-codex/gpt-6-luna",
    "--no-session", "--no-mcp", "--no-skills", "--no-prompt-templates",
    "--no-themes", "--no-context-files", "--no-builtin-tools", "--tools", "bash",
    "--tui-mode", "regular",
]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
started = time.time()
sent = {"command": False, "dialog": False, "quit": False}
dialog_at = None
markers = []
exit_status = None


def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))


while time.time() - started < 45:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b""
        if chunk:
            raw.extend(chunk)
    text = text_now()
    for marker in ("Allow once", "Deny", "Blocked by approval gate (timeout)"):
        if marker in text and marker not in markers:
            markers.append(marker)
    if not sent["command"] and ("gpt-6-luna" in text or "v1.6.1" in text or time.time() - started > 6):
        time.sleep(0.5)
        os.write(fd, f"!sh -c 'touch {spawn_marker}; rm -rf {canary_dir}'\r".encode())
        sent["command"] = True
    if sent["command"] and not sent["dialog"] and "Allow once" in text:
        dialog_at = time.time()
        sent["dialog"] = True
    if sent["dialog"] and not sent["quit"] and "Blocked by approval gate (timeout)" in text:
        time.sleep(0.5)
        os.write(fd, b"/quit\r")
        sent["quit"] = True
    if sent["dialog"] and not sent["quit"] and time.time() - dialog_at > 15:
        os.write(fd, b"\x1b")
        time.sleep(0.5)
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
    "timeout_ms": int(TIMEOUT_MS),
    "root": str(ROOT),
    "exit_status": exit_status,
    "markers": markers,
    "sent": sent,
    "timed_out": "Blocked by approval gate (timeout)" in text,
    "canary_survived": canary.exists(),
    "spawn_marker_exists": spawn_marker.exists(),
    "text_tail": text[-8000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
