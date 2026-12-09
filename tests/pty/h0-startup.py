import json
import os
import pty
import select
import signal
import subprocess
import sys
import time
from pathlib import Path

from pty_support import record_evidence, use_pty_helpers

use_pty_helpers('screen')
from screen import render  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
agent = os.environ.get('H0_AGENT_DIR') or str(Path.home() / '.pi/agent')
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)

master, slave = pty.openpty()
import fcntl
import struct
import termios
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
env = dict(PATH=os.environ['PATH'], HOME=os.environ.get('H0_HOME') or '/tmp/h0-env/home',
           TERM='xterm-256color', PI_CODING_AGENT_DIR=agent, PI_TELEMETRY='0')
process = subprocess.Popen(
    [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--no-session'],
    stdin=slave, stdout=slave, stderr=slave, cwd=os.environ.get('H0_CWD') or '/tmp/h0-env', env=env)
os.close(slave)
output = bytearray()
deadline = time.monotonic() + 6
while time.monotonic() < deadline:
    if select.select([master], [], [], 0.2)[0]:
        try:
            output.extend(os.read(master, 65536))
        except OSError:
            break
if process.poll() is None:
    process.send_signal(signal.SIGTERM)
try:
    process.wait(timeout=3)
except subprocess.TimeoutExpired:
    process.kill()
    process.wait(timeout=3)
os.close(master)

text = output.decode(errors='replace')
for bad in ('Cannot find module', 'Failed to load', 'failed to load', 'ERR_MODULE_NOT_FOUND'):
    assert bad not in text, (bad, text[-3000:])
screen = render(bytes(output), columns=100, lines=30)
loaded = [line.strip() for line in screen if line.strip()]
assert any('[Extensions]' in line for line in loaded), screen
record_evidence(f'h0-startup-{version}.json', {
    'host': version,
    'pi': pi,
    'agentDir': agent,
    'loaded': loaded,
    'screen': screen,
})
print('H0_STARTUP_PASS')
