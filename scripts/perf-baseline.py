#!/usr/bin/env python3
"""P0-08 editor-ready and idle-RSS sampler.

Endpoint per §12.2:
- monotonic spawn -> editor echoes harmless input
- 10s idle, then 5 RSS samples at 1Hz
Each sample gets an isolated agentDir (auth/models/settings copied).
"""
import argparse
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time
from pathlib import Path

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")


def rss_kib(pid: int) -> int | None:
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return int(out) if out else None
    except (subprocess.CalledProcessError, ValueError):
        return None


def median(values: list[int]) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def sample(extension: str | None, width: int, height: int, idle_seconds: float, rss_samples: int) -> dict:
    pi = os.environ["PI_BIN"]
    source_agent = os.environ["PI_AGENT_DIR"]
    root = Path(tempfile.mkdtemp(prefix="p0-perf-"))
    work = root / "work"
    sessions = root / "sessions"
    agent_dir = root / "agent"
    for path in (work, sessions, agent_dir):
        path.mkdir()
    for name in ("auth.json", "models.json", "settings.json"):
        source = Path(source_agent) / name
        if source.exists():
            shutil.copy2(source, agent_dir / name)
    settings_path = agent_dir / "settings.json"
    if settings_path.exists():
        try:
            settings = json.loads(settings_path.read_text())
            if isinstance(settings, dict) and "theme" in settings:
                del settings["theme"]
                settings_path.write_text(json.dumps(settings))
        except (OSError, ValueError):
            pass
    env = os.environ.copy()
    env.update({
        "PI_CODING_AGENT_DIR": str(agent_dir),
        "PI_CODING_AGENT_SESSION_DIR": str(sessions),
        "PI_OFFLINE": "1",
        "TERM": "xterm-256color",
    })
    argv = [
        pi, "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes",
        "--no-context-files", "--no-mcp", "--no-session", "--tui-mode", "regular",
        "--model", "openai-codex/gpt-6-luna",
    ]
    if extension is not None:
        argv.extend(["-e", extension])
    started = time.monotonic()
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(work)
        os.execvpe(pi, argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", height, width, 0, 0))
    raw = bytearray()
    ready_ms = None
    echoed = False
    input_sent = False
    samples: list[int] = []
    text = ""
    exit_status = None
    try:
        while time.monotonic() - started < 25:
            ready, _, _ = select.select([fd], [], [], 0.05)
            if ready:
                try:
                    chunk = os.read(fd, 65536)
                except OSError:
                    chunk = b""
                if chunk:
                    raw.extend(chunk)
            text = ANSI.sub("", raw.decode("utf-8", "replace"))
            if not input_sent and ("GPT-6 Luna medium" in text or (time.monotonic() - started > 6 and "gpt-6-luna" in text)):
                os.write(fd, b"ZQ")
                input_sent = True
                echo_deadline = time.monotonic() + 5.0
                while time.monotonic() < echo_deadline:
                    ready, _, _ = select.select([fd], [], [], 0.05)
                    if ready:
                        try:
                            raw.extend(os.read(fd, 65536))
                        except OSError:
                            pass
                    current = ANSI.sub("", raw.decode("utf-8", "replace"))
                    if "ZQ" in current:
                        echoed = True
                        ready_ms = round((time.monotonic() - started) * 1000, 1)
                        os.write(fd, b"\x7f\x7f")
                        break
                    time.sleep(0.02)
                if not echoed:
                    break
            if ready_ms is not None and not samples:
                idle_deadline = time.monotonic() + idle_seconds
                while time.monotonic() < idle_deadline:
                    time.sleep(0.1)
                for _ in range(rss_samples):
                    value = rss_kib(pid)
                    if value is not None:
                        samples.append(value)
                    time.sleep(1.0)
                os.write(fd, b"/quit\r")
            if samples:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done == pid:
                    exit_status = status
                    break
            done, status = os.waitpid(pid, os.WNOHANG)
            if done == pid:
                exit_status = status
                break
        if ready_ms is not None and exit_status is None:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done == pid:
                    exit_status = status
                    break
                time.sleep(0.05)
    finally:
        if exit_status is None:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                _, exit_status = os.waitpid(pid, 0)
            except ChildProcessError:
                pass
        try:
            os.close(fd)
        except OSError:
            pass
    return {
        "extension": extension,
        "ready_ms": ready_ms,
        "echoed": echoed,
        "rss_kib": samples,
        "rss_median_kib": median(samples),
        "exit_status": exit_status,
        "agent_dir": str(agent_dir),
        "args": argv,
        "cache": "OS cache not cleared; per-process module cache cold",
        "tail": text[-2000:],
        "root": str(root),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["A", "B", "D"], required=True)
    parser.add_argument("--samples", type=int, default=5)
    parser.add_argument("--width", type=int, default=120)
    parser.add_argument("--height", type=int, default=40)
    parser.add_argument("--idle-seconds", type=float, default=10.0)
    parser.add_argument("--rss-samples", type=int, default=5)
    args = parser.parse_args()
    candidate = Path(os.environ.get("PI_SUBAGENTS_CANDIDATE", ""))
    backup = Path(os.environ.get("PI_SUBAGENTS_UPSTREAM", ""))
    extension = None
    if args.mode == "B":
        extension = str(candidate / "bundle" / "index.js" if candidate.is_dir() else candidate)
    elif args.mode == "A":
        extension = str(backup / "bundle" / "index.js" if backup.is_dir() else backup)
    version = subprocess.check_output([os.environ["PI_BIN"], "--version"], text=True).strip()
    rows = [sample(extension, args.width, args.height, args.idle_seconds, args.rss_samples) for _ in range(args.samples)]
    report = {
        "mode": args.mode,
        "pi": os.environ["PI_BIN"],
        "version": version,
        "node": subprocess.check_output(["node", "-v"], text=True).strip(),
        "extension": extension,
        "source_agent_dir": os.environ["PI_AGENT_DIR"],
        "samples": rows,
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
