#!/usr/bin/env python3
"""Load the installed tool-UI combo with this extension in the real Pi TUI."""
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
COMPRESSOR = "/Users/jackice/dev/src/github.com/jackice/dotfiles/pi/.pi/agent/extensions/pi-shell-compressor/index.ts"


def main():
    root = tempfile.mkdtemp(prefix="pi-tool-ui-combo-")
    agent = os.path.join(root, "agent")
    os.makedirs(agent)
    for name in ("auth.json", "models.json"):
        source = os.path.join(os.path.expanduser("~"), ".pi", "agent", name)
        if os.path.exists(source):
            shutil.copy(source, os.path.join(agent, name))
    settings = {
        "packages": [
            "npm:@jackice/pi-tool-ui",
            "npm:@jackice/pi-ui@0.5.0",
            "npm:@jackice/pi-session-todo",
            "npm:@jackice/pi-prompt",
            "npm:@jackice/hashline",
        ],
    }
    with open(os.path.join(agent, "settings.json"), "w", encoding="utf8") as file:
        json.dump(settings, file)
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(PI, [PI, "--agent-dir", agent, "--no-session", "-e", BUNDLE, "-e", COMPRESSOR])
    buffer = b""
    started = time.time()
    sent = False
    try:
        while time.time() - started < 90:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                buffer += data
            if not sent and time.time() - started > 20:
                os.write(fd, b"/subagents help\r")
                sent = True
            if b"Usage: /subagents" in buffer:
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
    def version(relative):
        file = os.path.join(agent, "npm", "node_modules", relative, "package.json")
        if not os.path.exists(file):
            return None
        with open(file, encoding="utf8") as handle:
            return json.load(handle).get("version")

    jackice_dir = os.path.join(agent, "npm", "node_modules", "@jackice")
    listing = sorted(os.listdir(jackice_dir)) if os.path.isdir(jackice_dir) else []
    versions = {
        "listing": listing,
        "top-level-pi-ui": version("@jackice/pi-ui"),
        "tool-ui": version("@jackice/pi-tool-ui"),
        "nested-pi-ui": version("@jackice/pi-tool-ui/node_modules/@jackice/pi-ui"),
    }
    text = buffer.decode("utf-8", "replace")
    assert "Usage: /subagents" in text, text[-3000:]
    assert "Cannot find module" not in text, text[-3000:]
    print(json.dumps(versions, indent=2))
    print("tool-ui combo PASS")


if __name__ == "__main__":
    main()
