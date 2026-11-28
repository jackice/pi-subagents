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
MODE = sys.argv[1] if len(sys.argv) > 1 else "steer"
WIDTH = int(sys.argv[2]) if len(sys.argv) > 2 else 120
HEIGHT = int(sys.argv[3]) if len(sys.argv) > 3 else 40
SLOW_MS = {"steer": 1500, "stop": 5000, "escape": 5000, "inspector-esc": 1500, "reconnect": 3000, "reconcile": 3000}.get(MODE, 1500)

ROOT = Path(tempfile.mkdtemp(prefix=f"p0ctl-{MODE}-"))
WORK = ROOT / "work"
AGENT = ROOT / "agent"
SESSIONS = ROOT / "sessions"
CHILD = ROOT / "child"
CANARY = ROOT / "canary"
JOURNAL = ROOT / "journal"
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
    "P0_JOURNAL_ROOT": str(JOURNAL),
    "P0_SLOW_MS": str(SLOW_MS),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
    **({"P0_ACCEPTED_ONLY": "1"} if MODE == "reconcile" else {}),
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
sent = {"run": False, "action": False, "escape": False, "cancel": False, "confirm": False, "quit": False}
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
    for marker in ("P0_SUBAGENT_IDLE", "P0_SUBAGENT_RUNNING", "P0_SUBAGENT_CANCELLING", "P0_SUBAGENT_CANCELLED", "P0_SUBAGENT_DONE", "P0_SUBAGENT_INSPECTOR"):
        if marker in text and marker not in markers:
            markers.append(marker)
    if not sent["run"] and "P0_SUBAGENT_IDLE" in text:
        send_once("run", b"\x1bOS")  # F4
        sent["run"] = True
    if sent["run"] and not sent["action"] and canary("tool-start-slow_probe").exists():
        if MODE == "steer":
            send_once("action", b"\x1b[17~")  # F6
        elif MODE == "stop":
            send_once("action", b"\x1b[15~")  # F5
        elif MODE == "escape":
            send_once("action", b"\x1b")
        elif MODE == "inspector-esc":
            send_once("action", b"\x1bOR")  # F3
        elif MODE == "reconnect":
            send_once("action", b"\x1b[21~")  # F10 drop transport
        elif MODE == "reconcile":
            send_once("action", b"\x1b[23~")  # F11 reconcile accepted-only
        sent["action"] = True
    if MODE == "inspector-esc" and sent["action"] and not sent["escape"] and "P0_SUBAGENT_INSPECTOR" in text:
        send_once("escape", b"\x1b")
        sent["escape"] = True
    if MODE == "reconcile" and sent["action"] and not sent["confirm"] and "P0_RECONCILE" in text:
        send_once("confirm", b"y")
        sent["confirm"] = True
    if MODE == "reconnect" and sent["action"] and not sent["cancel"] and canary("transport-drop").exists():
        send_once("cancel", b"\x1b[15~")  # F5 after reconnect
        sent["cancel"] = True
    finished = {
        "steer": canary("done").exists(),
        "stop": canary("cancelled-shortcut").exists(),
        "escape": canary("cancelled-escape").exists(),
        "inspector-esc": canary("inspector-esc").exists() and canary("done").exists(),
        "reconnect": canary("cancelled-shortcut").exists(),
        "reconcile": canary("reconcile-confirmed").exists()
        and (canary("reconcile-runner-denied").exists() or canary("reconcile-runner-unexpected").exists())
        and canary("done").exists(),
    }[MODE]
    if sent["action"] and finished and not sent["quit"]:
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
done_text = canary("done").read_text() if canary("done").exists() else None
result = {
    "mode": MODE,
    "width": WIDTH,
    "height": HEIGHT,
    "slow_ms": SLOW_MS,
    "root": str(ROOT),
    "exit_status": exit_status,
    "markers": markers,
    "done_text": done_text,
    "journal_root": str(JOURNAL),
    "journal_runs": len(list((JOURNAL / "runs").iterdir())) if (JOURNAL / "runs").exists() else 0,
    "canaries": {
        name: canary(name).exists()
        for name in (
            "started", "done", "tool-start-slow_probe", "tool-end-slow_probe", "tool-aborted",
            "stop-request-shortcut", "cancelled-shortcut", "stop-request-escape", "cancelled-escape",
            "steer-queued", "steer-delivered", "inspector-open", "inspector-esc", "shutdown",
            "runtime-terminal", "receipt-accepted", "receipt-queued", "receipt-delivered",
            "cancel-receipt-accepted", "cancel-receipt-delivered", "cancel-receipt-unknown",
            "steer-receipt-accepted", "steer-receipt-queued", "steer-receipt-delivered",
            "transport-drop", "event-reconnect",
            "reconcile-confirmed", "reconcile-cancelled", "reconcile-none",
            "reconcile-runner-denied", "reconcile-runner-unexpected",
        )
    },
    "sent": sent,
    "text_tail": text[-4000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
