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
AGENT_DIR = os.path.expanduser("~/.pi/agent")
EXT = os.path.join(AGENT_DIR, "packages", "pi-subagents-0.0.0-p0.1", "bundle", "index.js")
RUN_ID = sys.argv[1]
WIDTH = int(sys.argv[2]) if len(sys.argv) > 2 else 120
HEIGHT = int(sys.argv[3]) if len(sys.argv) > 3 else 40

ROOT = Path(tempfile.mkdtemp(prefix="p0-real-control-"))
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
    PI, "--no-extensions", "-e", EXT,
    "--model", "openai-codex/gpt-6-luna",
    "--no-session", "--no-mcp", "--no-skills", "--no-prompt-templates",
    "--no-themes", "--no-context-files", "--no-builtin-tools", "--tools", "subagent",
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
sent = {"steer": False, "cancel": False, "confirm": False, "quit": False}
exit_status = None
markers = []

def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))

def send_once(key: str, data: bytes):
    if not sent[key]:
        os.write(fd, data)
        sent[key] = True

while time.time() - started < 60:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b""
        if chunk:
            raw.extend(chunk)
    text = text_now()
    for marker in ("steered", "Cancel subagent run", "cancelled", "run is already terminal"):
        if marker in text and marker not in markers:
            markers.append(marker)
    if not sent["steer"] and "gpt-6-luna" in text and "Startup is still in progress" not in text:
        time.sleep(0.5)
        send_once("steer", f"/subagents steer {RUN_ID} Please return the token now\r".encode())
    if sent["steer"] and not sent["cancel"] and "steered" in text:
        time.sleep(0.3)
        send_once("cancel", f"/subagents cancel {RUN_ID}\r".encode())
    if sent["cancel"] and not sent["confirm"] and "Cancel subagent run" in text:
        time.sleep(0.3)
        send_once("confirm", b"\r")
    if sent["confirm"] and not sent["quit"] and ("cancelled" in text or "already terminal" in text):
        time.sleep(0.5)
        send_once("quit", b"/quit\r")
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
    "run_id": RUN_ID,
    "width": WIDTH,
    "height": HEIGHT,
    "root": str(ROOT),
    "exit_status": exit_status,
    "markers": markers,
    "sent": sent,
    "text_tail": text[-6000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
