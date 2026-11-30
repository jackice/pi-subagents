import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import tempfile
import termios
import time
from pathlib import Path

PI = os.environ["PI_BIN"]
AGENT_DIR = os.environ.get("PI_SUBAGENTS_TEST_AGENT_DIR") or os.path.expanduser("~/.pi/agent")
EXT = os.environ["PI_SUBAGENTS_EXT"]
WIDTH = int(os.environ.get("WIDTH", "120"))
HEIGHT = int(os.environ.get("HEIGHT", "40"))
ROOT = Path(tempfile.mkdtemp(prefix="p0-active-redraw-"))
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
    "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files",
    "--no-mcp", "--no-session", "--tui-mode", "regular",
    "--model", "openai-codex/gpt-6-luna",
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
sent = {"prompt": False, "interrupt": False, "quit": False}
prompt_at = None
base_frames = 0
active_frames = 0
first_frame_ms = None
while time.time() - started < 35:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            raw.extend(os.read(fd, 65536))
        except OSError:
            pass
    text = ANSI.sub("", raw.decode("utf-8", "replace"))
    if not sent["prompt"] and "gpt-6-luna" in text:
        time.sleep(0.8)
        base_frames = raw.count(FRAME)
        os.write(fd, b"Write a 200 word story about a robot. Do not use tools.\r")
        sent["prompt"] = True
        prompt_at = time.monotonic()
        time.sleep(8.0)
        active_frames = raw.count(FRAME) - base_frames
        if active_frames:
            first_frame_ms = 0
        os.write(fd, b"\x1b")
        sent["interrupt"] = True
    if sent["interrupt"] and not sent["quit"]:
        time.sleep(0.5)
        os.write(fd, b"/quit\r")
        sent["quit"] = True
    done, _ = os.waitpid(pid, os.WNOHANG)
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
spinner = re.compile("[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]")
spinner_updates = len(spinner.findall(ANSI.sub("", raw.decode("utf-8", "replace"))))
(ROOT / "raw.log").write_bytes(bytes(raw))
print(json.dumps({
    "activeFrames8s": active_frames,
    "spinnerUpdates": spinner_updates,
    "activeHz": round(active_frames / 8.0, 3),
    "promptAt": prompt_at,
    "sent": sent,
    "tail": ANSI.sub("", raw.decode("utf-8", "replace"))[-1000:],
}, indent=2))
