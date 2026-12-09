import json
import os
import pty
import select
import signal
import struct
import fcntl
import subprocess
import tempfile
import termios
import time
from pathlib import Path

from pty_support import record_evidence, use_pty_helpers
use_pty_helpers('screen')
from screen import render

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)
repo = Path(__file__).resolve().parents[2]
bundle = Path(os.environ.get('H5_BUNDLE') or repo / 'bundle/index.js')
probe = repo / 'tests/pty/h5-busy-probe.ts'
provider = repo / 'tests/pty/h5-child-provider.ts'

with tempfile.TemporaryDirectory(prefix='h5-branch-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'; log = root / 'log.jsonl'
    home.mkdir(); (agent / 'agents').mkdir(parents=True)
    (agent / 'agents/h5-worker.md').write_text('---\nname: h5-worker\ndescription: H5 worker\ntools: read\n---\nWork.\n')
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))
    (root / 'h5-child-fixture.txt').write_text('H5_CHILD_FIXTURE\n')
    (root / 'h5-child-fixture-2.txt').write_text('H5_CHILD_FIXTURE_2\n')
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent),
               PI_TELEMETRY='0', H5_LOG=str(log), H5_RUNS=str(agent / 'subagents/runs'), H5_CHILD_READ=str(root))
    master, slave = pty.openpty(); fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
    process = subprocess.Popen([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', 'h5-branch-session',
                                '-ne', '-e', str(bundle), '-e', str(probe), '--model', 'h5/local', '--tools', 'task'],
                               stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
    os.close(slave); output = bytearray()

    def read(seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.1)[0]:
                try: data = os.read(master, 65536)
                except OSError: return
                if not data: return
                output.extend(data)

    def wait(marker, timeout=20):
        deadline = time.monotonic() + timeout
        while marker not in output and time.monotonic() < deadline: read(0.2)
        assert marker in output, output[-6000:].decode(errors='replace')

    try:
        read(2.5); os.write(master, b'Run H5\r')
        wait(b'H5_PARENT_DONE', timeout=45)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            read(0.3)
            if log.is_file() and 'agent_end' in log.read_text(): break
        read(1.0)
        os.write(master, b'/h5-branch\r')
        wait(b'H5_BRANCH_READY', timeout=10)
        wait(b'H5_BRANCH_CHANGED', timeout=15)
        changed = render(bytes(output), columns=120, lines=30)
        os.write(master, b'\x1b'); read(0.4)
        record_evidence(f'h5-branch-{version}.json', {
            'host': version, 'bundle': str(bundle),
            'changedVisible': [line for line in changed if line.strip()],
            'note': 'real ctx.navigateTree while the probe viewer was open',
        })
    finally:
        if process.poll() is None: process.send_signal(signal.SIGTERM)
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
        os.close(master)
print('H5_BRANCH_PASS')
