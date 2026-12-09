#!/usr/bin/env python3
"""Drive /subagents resume in the real Pi TUI against a restored fixture run."""
import fcntl
import json
import re
import os
import pty
import select
import shutil
import struct
import termios
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PI = shutil.which("pi") or os.path.expanduser("~/.bun/bin/pi")
BUNDLE = os.environ.get("PI_SUBAGENTS_EXTENSION") or os.path.join(ROOT, "bundle", "index.js")
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)")


def main():
    root = tempfile.mkdtemp(prefix="pi-tui-resume-")
    agent = os.path.join(root, "agent")
    os.makedirs(os.path.join(agent, "agents"))
    attempt = os.path.join(agent, "subagents", "runs", "resume-run", "attempts", "attempt-0")
    os.makedirs(attempt)
    with open(os.path.join(agent, "agents", "worker.md"), "w", encoding="utf8") as file:
        file.write("---\nname: worker\ndescription: Worker\ntools: read\nmodel: missing/model\n---\nWorker.\n")
    now = int(time.time() * 1000)
    with open(os.path.join(attempt, "run.json"), "w", encoding="utf8") as file:
        json.dump({
            "runId": "resume-run", "attemptId": "attempt-0", "agentId": "worker", "task": "old task",
            "mode": "background", "state": "failed", "cwd": root, "tools": ["read"], "queuedAt": now - 1000,
            "startedAt": now - 1000, "endedAt": now - 500, "error": "fixture failure",
            "sessionPath": os.path.join(root, "session.jsonl"), "usage": {"completeness": "partial"},
            "cleanup": "confirmed", "revision": 2, "sessionId": "g6-resume-session", "branchId": "root",
        }, file)
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(root)
        env = {
            **os.environ, "PI_CODING_AGENT_DIR": agent, "PI_CODING_AGENT_SESSION_DIR": os.path.join(root, "sessions"),
            "TERM": "xterm-256color", "PI_OFFLINE": "1",
        }
        os.execvpe(PI, [PI, "--session-id", "g6-resume-session", "--no-extensions", "-e", BUNDLE, "--no-skills",
                       "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-mcp", "--tui-mode", "regular"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 120, 0, 0))
    buffer = b""
    started = time.time()
    sent = False
    startup_seen = None
    try:
        while time.time() - started < 10:
            ready, _, _ = select.select([fd], [], [], 0.3)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                buffer += data
            plain = ANSI.sub("", buffer.decode("utf-8", "replace"))
            if startup_seen is None and "/ commands" in plain:
                startup_seen = time.monotonic()
            if not sent and startup_seen is not None and time.monotonic() - startup_seen >= 3.5:
                os.write(fd, b"/subagents resume resume-run again\r")
                sent = True
            if "resumed resume-run" in plain:
                break
    finally:
        try:
            os.write(fd, b"\x03")
        except OSError:
            pass
        try:
            os.kill(pid, 9)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)
        os.close(fd)
        shutil.rmtree(root, ignore_errors=True)
    text = ANSI.sub("", buffer.decode("utf-8", "replace"))
    if "resumed resume-run" not in text:
        print(text[-4000:])
    assert "resumed resume-run" in text
    print("resume command PASS")


if __name__ == "__main__":
    main()
