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
REPO = HERE.parent.parent
EXT = str(REPO / "index.ts")
WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40
MODE = sys.argv[3] if len(sys.argv) > 3 else "id"

ROOT = Path(tempfile.mkdtemp(prefix="p0-product-reconcile-"))
WORK = ROOT / "work"
AGENT = ROOT / "agent"
SESSIONS = ROOT / "sessions"
for path in (WORK, AGENT, SESSIONS):
    path.mkdir(parents=True, exist_ok=True)
COMMANDS = ROOT / "commands.jsonl"
COMMANDS.write_text(json.dumps({
    "commandId": "product-accepted",
    "kind": "steer",
    "payload": "NOT_EXECUTED",
    "state": "accepted",
    "timestamp": int(time.time() * 1000),
}) + "\n", encoding="utf-8")
RECONCILIATIONS = Path(f"{COMMANDS}.reconciliations.jsonl")

env = os.environ.copy()
env.update({
    "PI_CODING_AGENT_DIR": str(AGENT),
    "PI_CODING_AGENT_SESSION_DIR": str(SESSIONS),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
})
argv = [
    PI, "--no-extensions", "-e", EXT,
    "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files",
    "--no-mcp", "--no-session", "--tui-mode", "regular",
]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
started = time.time()
sent = {"command": False, "select": False, "confirm": False, "quit": False}
exit_status = None
markers = []

def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))

def send_once(key: str, data: bytes):
    if not sent[key]:
        os.write(fd, data)
        sent[key] = True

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
    for marker in ("Select accepted-only command", "Reconcile accepted-only command", "Decision: abandon", "reconciled product-accepted"):
        if marker in text and marker not in markers:
            markers.append(marker)
    if not sent["command"] and ("Press ctrl+o" in text or "Pi can explain" in text or "/ commands" in text):
        if MODE == "list":
            send_once("command", f"/subagents reconcile --list --journal {COMMANDS}\r".encode())
        else:
            send_once("command", f"/subagents reconcile product-accepted --journal {COMMANDS} --reason pty-product\r".encode())
    if MODE == "list" and sent["command"] and not sent["select"] and "Select accepted-only command" in text:
        time.sleep(0.2)
        send_once("select", b"\r")
    if sent["command"] and not sent["confirm"] and "Reconcile accepted-only command" in text:
        time.sleep(0.2)
        send_once("confirm", b"\r")
    if sent["confirm"] and RECONCILIATIONS.exists() and not sent["quit"]:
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
reconciliations = RECONCILIATIONS.read_text(encoding="utf-8") if RECONCILIATIONS.exists() else ""
result = {
    "mode": MODE,
    "width": WIDTH,
    "height": HEIGHT,
    "root": str(ROOT),
    "exit_status": exit_status,
    "markers": markers,
    "sent": sent,
    "commands": COMMANDS.read_text(encoding="utf-8"),
    "reconciliations": reconciliations,
    "reconciled": "product-accepted" in reconciliations,
    "text_tail": text[-4000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
