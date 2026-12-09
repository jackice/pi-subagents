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
HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EXT = str(REPO / "index.ts")
WIDTH = int(sys.argv[1]) if len(sys.argv) > 1 else 120
HEIGHT = int(sys.argv[2]) if len(sys.argv) > 2 else 40
MODE = sys.argv[3] if len(sys.argv) > 3 else "doctor"

ROOT = Path(tempfile.mkdtemp(prefix="p0-product-doctor-"))
WORK = ROOT / "work"
AGENT = ROOT / "agent"
SESSIONS = ROOT / "sessions"
LAUNCH = AGENT / "subagents" / "run" / "launch"
for path in (WORK, AGENT, SESSIONS, LAUNCH):
    path.mkdir(parents=True, exist_ok=True)
if MODE in ("inspect", "inspect-live", "inspect-search"):
    base = LAUNCH.parent
    (base / "events.jsonl").write_text(
        json.dumps({"runId": "product-run", "attemptId": "product-attempt", "sequence": 1, "event": {"type": "state", "state": "running"}}) + "\n" +
        json.dumps({"runId": "product-run", "attemptId": "product-attempt", "sequence": 2, "event": {"type": "tool_start", "toolName": "slow_probe"}}) + "\n",
        encoding="utf-8",
    )
    (base / "result.json").write_text(json.dumps({"state": "succeeded", "text": "SECRET"}), encoding="utf-8")
(LAUNCH / "launch.json").write_text(json.dumps({
    "runId": "product-run",
    "attemptId": "product-attempt",
    "nonce": "product-nonce",
    "manifestPath": "/tmp/product-manifest.json",
    "createdAt": int(time.time() * 1000),
    "updatedAt": int(time.time() * 1000),
    "state": "intent",
}, indent=2), encoding="utf-8")
if MODE == "status":
    attempt = AGENT / "subagents" / "runs" / "product-run" / "attempts" / "product-attempt"
    attempt.mkdir(parents=True)
    (attempt / "run.json").write_text(json.dumps({
        "runId": "product-run", "attemptId": "product-attempt", "sessionId": "product-status-session",
        "branchId": "root", "agentId": "probe", "task": "status fixture", "mode": "background",
        "state": "succeeded", "cwd": str(WORK), "tools": [], "queuedAt": 1, "endedAt": 2,
        "usage": {"completeness": "unknown"}, "cleanup": "confirmed", "revision": 1,
    }), encoding="utf-8")
    STATUS_LINE = "product-run/product-attempt state=succeeded"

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
    "--no-mcp", "--tui-mode", "regular",
]
argv.extend(["--session-id", "product-status-session"] if MODE == "status" else ["--no-session"])

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK)
    os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray()
started = time.time()
sent = {"command": False, "search": False, "clear": False, "close": False, "mutation": False, "quit": False}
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
    if MODE == "status":
        wanted = ("Subagent runs (1)", STATUS_LINE)
    elif MODE in ("inspect", "inspect-live", "inspect-search"):
        wanted = ("doctor: status=pending", "result: present state=succeeded textChars=6", "#1 state=running", "#2 tool_start tool=slow_probe", "#3 tool_end tool=slow_probe") if MODE == "inspect-live" else ("doctor: status=pending", "result: present state=succeeded textChars=6", "#1 state=running", "#2 tool_start tool=slow_probe")
    else:
        wanted = ("status=pending", "safeToRelaunch=false", "finding: launch intent exists without a claim")
    for marker in wanted:
        if marker in text and marker not in markers:
            markers.append(marker)
    if not sent["command"] and ("Press ctrl+o" in text or "Pi can explain" in text or "/ commands" in text):
        if MODE == "status":
            command = "/subagents status\r"
        elif MODE in ("inspect", "inspect-live", "inspect-search"):
            command = f"/subagents inspect --launch {LAUNCH} --events 2\r"
        else:
            command = f"/subagents doctor --launch {LAUNCH}\r"
        send_once("command", command.encode())
    if MODE == "status":
        ready_text = STATUS_LINE
    elif MODE in ("inspect", "inspect-live", "inspect-search"):
        ready_text = "#2 tool_start tool=slow_probe"
    else:
        ready_text = "status=pending"
    if MODE == "inspect-search" and sent["command"] and not sent["search"] and "#2 tool_start tool=slow_probe" in text:
        send_once("search", b"/result\r")
    if MODE == "inspect-search" and sent["search"] and not sent["clear"] and "filter: result" in text:
        time.sleep(0.2)
        send_once("clear", b"\x1b")
    if MODE == "inspect-search" and sent["clear"] and not sent["close"]:
        time.sleep(0.2)
        send_once("close", b"\x1b")
    if MODE == "inspect-live" and sent["command"] and not sent["mutation"] and "#2 tool_start tool=slow_probe" in text:
        events = LAUNCH.parent / "events.jsonl"
        with events.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"runId": "product-run", "attemptId": "product-attempt", "sequence": 3, "event": {"type": "tool_end", "toolName": "slow_probe", "isError": False}}) + "\n")
        sent["mutation"] = True
    live_ready = MODE != "inspect-live" or "#3 tool_end tool=slow_probe" in text
    if MODE != "inspect-search" and sent["command"] and not sent["close"] and ready_text in text and live_ready:
        time.sleep(0.2)
        send_once("close", b"\x1b" if MODE in ("inspect", "inspect-live") else b"\r")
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
    "mode": MODE,
    "width": WIDTH,
    "height": HEIGHT,
    "root": str(ROOT),
    "launch_dir": str(LAUNCH),
    "exit_status": exit_status,
    "markers": markers,
    "sent": sent,
    "text_tail": text[-4000:],
}
print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
