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
AGENT_DIR = os.path.expanduser("~/.pi/agent")
EXT = os.path.join(AGENT_DIR, "packages", "pi-subagents-0.0.0-p0.1", "bundle", "index.js")
WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40

ROOT = Path(tempfile.mkdtemp(prefix="p0-real-dashboard-"))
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
sent = {"inspect": False, "select": False, "close": False, "quit": False}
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
    for marker in ("Subagents dashboard", "Subagents dashboard", "Esc close", "↑/↓"):
        if marker in text and marker not in markers:
            markers.append(marker)
    dashboard_open = "Subagents dashboard" in text or "↑/↓" in text
    if not sent["inspect"] and ("gpt-6-luna" in text or "v1.6.1" in text or time.time() - started > 6) and "Startup is still in progress" not in text:
        time.sleep(0.5)
        send_once("inspect", b"/subagents dashboard\r")
    if sent["inspect"] and not sent["select"] and dashboard_open:
        time.sleep(0.3)
        send_once("select", b"\r")
    if sent["select"] and not sent["close"] and dashboard_open:
        time.sleep(0.5)
        send_once("close", b"q")
    if sent["close"] and not sent["quit"]:
        time.sleep(0.3)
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
