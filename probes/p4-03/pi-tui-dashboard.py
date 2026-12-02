#!/usr/bin/env python3
"""Drive the dashboard cancel and steer actions inside the real Pi TUI."""
import os
import pty
import select
import shutil
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PI = shutil.which("pi") or os.path.expanduser("~/.bun/bin/pi")
EXTENSION = os.path.join(ROOT, "probes", "p4-03", "dashboard-fixture-extension.ts")


def main():
    root = tempfile.mkdtemp(prefix="pi-tui-dashboard-")
    agent = os.path.join(root, "agent")
    os.makedirs(agent)
    with open(os.path.join(agent, "settings.json"), "w", encoding="utf8") as file:
        file.write("{}")
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(PI, [PI, "--agent-dir", agent, "--no-session", "--no-extensions", "-e", EXTENSION])
    buffer = b""
    started = time.time()
    sent_open = sent_cancel = sent_steer = False
    try:
        while time.time() - started < 40:
            ready, _, _ = select.select([fd], [], [], 0.3)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                buffer += data
            elapsed = time.time() - started
            if not sent_open and elapsed > 5:
                os.write(fd, b"/fixture-dashboard\r")
                sent_open = True
            if not sent_cancel and b"Subagents dashboard" in buffer and elapsed > 7:
                os.write(fd, b"c")
                time.sleep(0.3)
                os.write(fd, b"y")
                sent_cancel = True
            if not sent_steer and b"cancel: cancelled" in buffer:
                os.write(fd, b"s")
                time.sleep(0.2)
                os.write(fd, b"hurry")
                time.sleep(0.2)
                os.write(fd, b"\r")
                sent_steer = True
            if b"steer: steered" in buffer:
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
    assert "Subagents dashboard" in text, text[-2000:]
    assert "cancel: cancelled" in text, text[-2000:]
    assert "steer: steered" in text, text[-2000:]
    print("dashboard cancel/steer PASS")


if __name__ == "__main__":
    main()
