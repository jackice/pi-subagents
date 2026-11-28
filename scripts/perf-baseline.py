#!/usr/bin/env python3
"""Measure Pi TUI cold-start and idle RSS for baseline A/B/D.

A = installed nicobailon/pi-subagents backup
B = current candidate bundle
D = Pi without subagents

This is a P0-08 preparation harness, not a frozen performance gate.
"""
import argparse
import fcntl
import json
import os
import pty
import re
import select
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


def sample(extension: str | None, width: int, height: int, hold_s: float) -> dict:
    pi = os.environ["PI_BIN"]
    agent_dir = os.environ["PI_AGENT_DIR"]
    root = Path(tempfile.mkdtemp(prefix="p0-perf-"))
    work = root / "work"
    sessions = root / "sessions"
    work.mkdir()
    sessions.mkdir()
    env = os.environ.copy()
    env.update({
        "PI_CODING_AGENT_DIR": agent_dir,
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
    started = time.time()
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(work)
        os.execvpe(pi, argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", height, width, 0, 0))
    raw = bytearray()
    ready_ms = None
    samples: list[int] = []
    text = ""
    exit_status = None
    try:
        while time.time() - started < 20:
            ready, _, _ = select.select([fd], [], [], 0.05)
            if ready:
                try:
                    chunk = os.read(fd, 65536)
                except OSError:
                    chunk = b""
                if chunk:
                    raw.extend(chunk)
            text = ANSI.sub("", raw.decode("utf-8", "replace"))
            if ready_ms is None and ("v1.6.1" in text or "gpt-6-luna" in text or "Press ctrl+o" in text):
                ready_ms = round((time.time() - started) * 1000)
                deadline = time.time() + hold_s
                while time.time() < deadline:
                    value = rss_kib(pid)
                    if value is not None:
                        samples.append(value)
                    time.sleep(0.1)
                os.write(fd, b"/quit\r")
            if samples and ready_ms is not None:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done == pid:
                    exit_status = status
                    break
            done, status = os.waitpid(pid, os.WNOHANG)
            if done == pid:
                exit_status = status
                break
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
        "rss_kib": samples,
        "rss_median_kib": sorted(samples)[len(samples) // 2] if samples else None,
        "exit_status": exit_status,
        "tail": text[-2000:],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["A", "B", "D"], required=True)
    parser.add_argument("--samples", type=int, default=5)
    parser.add_argument("--width", type=int, default=120)
    parser.add_argument("--height", type=int, default=40)
    parser.add_argument("--hold", type=float, default=1.0)
    args = parser.parse_args()
    candidate = Path(os.environ.get("PI_SUBAGENTS_CANDIDATE", ""))
    backup = Path(os.environ.get("PI_SUBAGENTS_UPSTREAM", ""))
    extension = None
    if args.mode == "B":
        extension = str(candidate / "bundle" / "index.js" if candidate.is_dir() else candidate)
    elif args.mode == "A":
        extension = str(backup / "bundle" / "index.js" if backup.is_dir() else backup)
    report = {
        "mode": args.mode,
        "pi": os.environ["PI_BIN"],
        "version": subprocess.check_output([os.environ["PI_BIN"], "--version"], text=True).strip(),
        "extension": extension,
        "samples": [sample(extension, args.width, args.height, args.hold) for _ in range(args.samples)],
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
