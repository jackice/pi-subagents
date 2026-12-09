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
provider = repo / 'tests/pty/h5-detached-provider.mjs'

with tempfile.TemporaryDirectory(prefix='h5-disconnect-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'; log = root / 'log.jsonl'
    home.mkdir(); (agent / 'agents').mkdir(parents=True)
    (agent / 'agents/h5-worker.md').write_text('---\nname: h5-worker\ndescription: H5 worker\ntools: read\n---\nWork slowly.\n')
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))
    (root / 'h5-child-fixture.txt').write_text('H5_CHILD_FIXTURE\n')
    (root / 'h5-child-fixture-2.txt').write_text('H5_CHILD_FIXTURE_2\n')
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent),
               PI_TELEMETRY='0', H5_LOG=str(log), H5_SESSIONS=str(agent / 'subagents/sessions'),
               H5_RUNS=str(agent / 'subagents/runs'), H5_CHILD_READ=str(root),
               PI_SUBAGENTS_TEST_HOOKS='1', PI_SUBAGENTS_TEST_PROVIDER_MODULE=str(provider), H5_MODE='background')
    master, slave = pty.openpty(); fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
    process = subprocess.Popen([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', 'h5-disconnect-session',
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

    def rows():
        base = agent / 'subagents/runs'; found = {}
        if not base.is_dir(): return found
        for run_dir in base.iterdir():
            attempts = run_dir / 'attempts'
            if not attempts.is_dir(): continue
            for attempt in attempts.iterdir():
                file = attempt / 'run.json'
                if file.is_file(): found[attempt.name] = json.loads(file.read_text())
        return found

    try:
        read(2.5); os.write(master, b'Run H5 detached\r')
        wait(b'H5_BG_DONE', timeout=30)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            read(0.4)
            live = [row for row in rows().values() if row.get('state') == 'running']
            if live and list((agent / 'subagents/runs').glob('*/attempts/*/observation.json')): break
        live = [row for row in rows().values() if row.get('state') == 'running']
        assert live, rows()
        attempt_id = live[0]['attemptId']
        os.write(master, b'\x1bg'); wait(b'H5_BUSY_OVERLAY')
        os.write(master, b't'); wait(b'H5_TRANSCRIPT_PROBE')
        os.write(master, b'r')
        deadline = time.monotonic() + 10
        while b'STATE=running' not in output and time.monotonic() < deadline:
            read(0.3); os.write(master, b'r')
        assert b'STATE=running' in output, output[-6000:].decode(errors='replace')
        # Kill the detached runner process, then force refreshes.
        ps = subprocess.run(['ps', '-axo', 'pid=,command='], capture_output=True, text=True, check=True).stdout
        pids = [int(line.split(None, 1)[0]) for line in ps.splitlines()
                if 'detached-runner.js' in line and str(agent) in line]
        assert pids, 'detached runner pid not found'
        for pid in pids: os.kill(pid, signal.SIGKILL)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            read(0.4); os.write(master, b'r')
            if all(row.get('state') != 'running' for row in rows().values()): break
        rows_now = rows()
        assert rows_now and all(row.get('state') != 'running' for row in rows_now.values()), rows_now
        os.write(master, b'r'); read(0.8)
        screen = render(bytes(output), columns=120, lines=30)
        current = '\n'.join(screen)
        assert 'STATE=running' not in current, current
        assert 'BOUND=yes' in current, current
        record_evidence(f'h5-disconnect-{version}.json', {
            'host': version, 'bundle': str(bundle), 'attemptId': attempt_id,
            'killedPids': pids,
            'terminal': [{'attemptId': k, 'state': v.get('state')} for k, v in rows_now.items()],
            'visible': [line for line in screen if line.strip()],
        })
    finally:
        if process.poll() is None: process.send_signal(signal.SIGTERM)
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
        os.close(master)
print('H5_DISCONNECT_PASS')
