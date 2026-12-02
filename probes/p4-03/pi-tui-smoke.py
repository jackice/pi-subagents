#!/usr/bin/env python3
"""Launch the real Pi TUI with the built extension and exercise slash commands."""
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


def run(command: str, needle: str, timeout: int = 30):
    root = tempfile.mkdtemp(prefix="pi-tui-p4-")
    agent = os.path.join(root, "agent")
    os.makedirs(os.path.join(agent, "agents"))
    for name in ("auth.json", "models.json"):
        source = os.path.join(os.path.expanduser("~"), ".pi", "agent", name)
        if os.path.exists(source):
            shutil.copy(source, os.path.join(agent, name))
    with open(os.path.join(agent, "settings.json"), "w", encoding="utf8") as file:
        file.write("{}")
    with open(os.path.join(agent, "agents", "probe.md"), "w", encoding="utf8") as file:
        file.write("---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n")
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(PI, [PI, "--agent-dir", agent, "--no-session", "--no-extensions", "-e", BUNDLE])
    buffer = b""
    started = time.time()
    sent = False
    try:
        while time.time() - started < timeout:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                buffer += data
            if not sent and time.time() - started > 5:
                os.write(fd, f"{command}\r".encode())
                sent = True
            if needle.encode() in buffer:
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
    return {"command": command, "found": needle in text, "ansi": "\x1b[" in text, "bytes": len(buffer)}


def main():
    report = [
        run("/subagents help", "Usage: /subagents"),
        run("/subagents dashboard", "Subagents dashboard"),
    ]
    print(json.dumps(report, indent=2))
    if not all(item["found"] and item["ansi"] for item in report):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
