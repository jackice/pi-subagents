#!/usr/bin/env python3
"""Drive /subagents resume in the real Pi TUI against a restored fixture run."""
import json
import os
import pty
import select
import shutil
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PI = shutil.which("pi") or os.path.expanduser("~/.bun/bin/pi")
BUNDLE = os.path.join(ROOT, "bundle", "index.js")


def main():
    root = tempfile.mkdtemp(prefix="pi-tui-resume-")
    agent = os.path.join(root, "agent")
    os.makedirs(os.path.join(agent, "agents"))
    os.makedirs(os.path.join(agent, "subagents", "runtime"))
    for name in ("auth.json", "models.json"):
        source = os.path.join(os.path.expanduser("~"), ".pi", "agent", name)
        if os.path.exists(source):
            shutil.copy(source, os.path.join(agent, name))
    with open(os.path.join(agent, "settings.json"), "w", encoding="utf8") as file:
        file.write("{}")
    with open(os.path.join(agent, "agents", "worker.md"), "w", encoding="utf8") as file:
        file.write("---\nname: worker\ndescription: Worker\ntools: read\nmodel: missing/model\n---\nWorker.\n")
    now = int(time.time() * 1000)
    with open(os.path.join(agent, "subagents", "runtime", "runs.json"), "w", encoding="utf8") as file:
        json.dump([{
            "runId": "resume-run", "attemptId": "attempt-0", "agentId": "worker", "task": "old task",
            "mode": "background", "state": "failed", "cwd": root, "tools": ["read"], "queuedAt": now - 1000,
            "startedAt": now - 1000, "endedAt": now - 500, "error": "fixture failure",
            "sessionPath": os.path.join(root, "session.jsonl"), "usage": {"completeness": "partial"},
            "cleanup": "confirmed", "revision": 2, "sessionId": "g6-resume-session",
        }], file)
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(PI, [PI, "--agent-dir", agent, "--session-id", "g6-resume-session", "--no-extensions", "-e", BUNDLE])
    buffer = b""
    started = time.time()
    sent = False
    try:
        while time.time() - started < 30:
            ready, _, _ = select.select([fd], [], [], 0.3)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                buffer += data
            if not sent and time.time() - started > 10:
                os.write(fd, b"/subagents resume resume-run again\r")
                sent = True
            if b"resumed resume-run" in buffer:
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
        shutil.rmtree(root, ignore_errors=True)
    text = buffer.decode("utf-8", "replace")
    if "resumed resume-run" not in text:
        print(text[-4000:])
    assert "resumed resume-run" in text
    print("resume command PASS")


if __name__ == "__main__":
    main()
