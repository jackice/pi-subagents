import fcntl
import json
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

state_file = os.environ["Q20_STATE"]
result_file = os.environ["Q20_RESULT"]

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
buffer = bytearray()

def read_for(seconds):
    deadline = time.time() + seconds
    while time.time() < deadline:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if not ready:
            continue
        try:
            data = os.read(fd, 65536)
        except OSError:
            return
        if not data:
            return
        buffer.extend(data)

def read_until(predicate, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        read_for(0.1)
        if predicate():
            return True
    return False

def state_phase():
    try:
        with open(state_file, "r", encoding="utf-8") as handle:
            return json.load(handle).get("phase")
    except Exception:
        return None

read_for(2.2)
os.write(fd, b"stream please\r")
started = read_until(lambda: state_phase() == "started", 12.0)
read_for(0.35)
os.write(fd, b"\x1bs")  # alt+s
read_for(1.0)
clean = re.sub(rb"\x1b\[[0-9;?]*[A-Za-z]", b"", bytes(buffer))
clean = re.sub(rb"\x1b\][^\x07]*\x07", b"", clean)
overlay = b"[1 Runs]" in clean and b"Subagents" in clean
os.write(fd, b"\x1b")  # esc back
read_for(0.35)
completed = read_until(lambda: state_phase() == "completed", 15.0)
read_for(1.0)
os.write(fd, b"\x03")
read_for(0.8)
try:
    os.close(fd)
except OSError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass

with open(result_file, "w", encoding="utf-8") as handle:
    json.dump({"started": started, "overlay": overlay, "completed": completed, "text": clean[-12000:].decode("utf-8", "replace")}, handle)
sys.stdout.buffer.write(bytes(buffer))
