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
MODE = sys.argv[1] if len(sys.argv) > 1 else "takeover"
WIDTH = int(sys.argv[2]) if len(sys.argv) > 2 else 120
HEIGHT = int(sys.argv[3]) if len(sys.argv) > 3 else 40
ROOT = Path(tempfile.mkdtemp(prefix=f"p0gov-{MODE}-"))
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
    "P0_JOURNAL_ROOT": str(ROOT / "journal"),
    "P0_SLOW_MS": "5000" if MODE == "takeover" else "3000",
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
})
if MODE == "cleanup":
    env["P0_KILL_RUNNER_MS"] = "300"
argv = [PI, "--no-extensions", "-e", EXT, "--no-skills", "--no-prompt-templates", "--no-themes",
        "--no-context-files", "--no-mcp", "--no-session", "--tui-mode", "regular"]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
started = time.time()
sent = {"run": False, "open": False, "escape": False, "confirm": False, "cancel": False, "quit": False}
f8_at = None
exit_status = None
markers = []

def text_now() -> str:
    return ANSI.sub("", raw.decode("utf-8", "replace"))

def send_once(key: str, data: bytes):
    if not sent[key]:
        os.write(fd, data)
        sent[key] = True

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
    for marker in ("P0_SUBAGENT_IDLE", "P0_SUBAGENT_RUNNING", "P0_SUBAGENT_DONE", "P0_DOCTOR", "P0_CLEANUP", "P0_TAKEOVER"):
        if marker in text and marker not in markers:
            markers.append(marker)

    if not sent["run"] and "P0_SUBAGENT_IDLE" in text:
        send_once("run", b"\x1bOS")  # F4
        sent["run"] = True

    if MODE == "takeover":
        if sent["run"] and not sent["open"] and canary("tool-start-slow_probe").exists():
            send_once("open", b"\x1b[20~")  # F9
            sent["open"] = True
        if sent["open"] and not sent["confirm"] and "P0_TAKEOVER" in text:
            send_once("confirm", b"y")
            sent["confirm"] = True
        if sent["confirm"] and not sent["cancel"] and canary("takeover-confirmed").exists():
            send_once("cancel", b"\x1b[15~")  # F5
            sent["cancel"] = True
        finished = canary("cancelled-shortcut").exists()
    else:
        if sent["run"] and not sent["open"] and canary("runner-exit").exists():
            send_once("open", b"\x1b[18~")  # F7
            sent["open"] = True
        if sent["open"] and not sent["escape"] and ("P0_DOCTOR" in text or canary("doctor-interrupted").exists()):
            send_once("escape", b"\x1b")
            f8_at = time.time() + 0.3
        if sent["escape"] and not sent["confirm"] and f8_at is not None and time.time() >= f8_at:
            send_once("confirm", b"\x1b[19~")  # F8
            sent["confirm"] = True
        if sent["confirm"] and not sent["cancel"] and "P0_CLEANUP" in text:
            send_once("cancel", b"y")
            sent["cancel"] = True
        finished = canary("cleanup-confirmed").exists()

    if sent["run"] and finished and not sent["quit"]:
        time.sleep(0.3)
        send_once("quit", b"/quit\r")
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
    "mode": MODE,
    "markers": markers,
    "exit_status": exit_status,
    "canaries": {name: canary(name).exists() for name in (
        "started", "done", "runner-exit", "doctor-interrupted", "doctor-ready", "cleanup-confirmed",
        "takeover-confirmed", "cancel-receipt-delivered", "runtime-terminal", "shutdown")},
    "sent": sent,
    "text_tail": text[-4000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
