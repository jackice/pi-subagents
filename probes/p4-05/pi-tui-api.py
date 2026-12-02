#!/usr/bin/env python3
"""Call the public API from a second extension inside the real Pi TUI."""
import os
import pty
import select
import shutil
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PI = shutil.which("pi") or os.path.expanduser("~/.bun/bin/pi")
BUNDLE = os.path.join(ROOT, "bundle", "index.js")
CLIENT = os.path.join(ROOT, "probes", "p4-05", "api-client-extension.ts")


def main():
    root = tempfile.mkdtemp(prefix="pi-tui-api-")
    agent = os.path.join(root, "agent")
    os.makedirs(agent)
    with open(os.path.join(agent, "settings.json"), "w", encoding="utf8") as file:
        file.write("{}")
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(PI, [PI, "--agent-dir", agent, "--no-session", "--no-extensions", "-e", BUNDLE, "-e", CLIENT])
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
            if not sent and time.time() - started > 5:
                os.write(fd, b"/api-hello\r")
                sent = True
            if b"api-ok" in buffer:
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
    assert "api-ok" in text, text[-2500:]
    print("second extension API PASS")


if __name__ == "__main__":
    main()
