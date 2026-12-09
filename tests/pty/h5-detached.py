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
session_id = 'h5-detached-session'

with tempfile.TemporaryDirectory(prefix='h5-detached-') as directory:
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
    process = subprocess.Popen([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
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

    def runs():
        base = agent / 'subagents/runs'
        found = {}
        if not base.is_dir(): return found
        for run_dir in base.iterdir():
            for attempt in (run_dir / 'attempts').iterdir() if (run_dir / 'attempts').is_dir() else []:
                file = attempt / 'run.json'
                if file.is_file():
                    found[attempt.name] = json.loads(file.read_text())
        return found

    def observation_files():
        base = agent / 'subagents/runs'
        files = list(base.glob('*/attempts/*/observation.json')) if base.is_dir() else []
        return {f.parent.name: json.loads(f.read_text()) for f in files}

    try:
        read(2.5); output.clear()
        os.write(master, b'Run H5 detached\r')
        wait(b'H5_BG_DONE', timeout=30)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            read(0.4)
            if observation_files() and any(row.get('state') == 'running' for row in runs().values()): break
        obs = observation_files(); rows = runs()
        assert obs, (rows, output[-3000:].decode(errors='replace'))
        live = [row for row in rows.values() if row.get('state') == 'running']
        assert live, rows
        os.write(master, b'\x1bg'); wait(b'H5_BUSY_OVERLAY')
        os.write(master, b't'); wait(b'H5_TRANSCRIPT_PROBE')
        os.write(master, b'r')
        deadline = time.monotonic() + 15
        while b'BOUND=yes' not in output and time.monotonic() < deadline:
            read(0.3); os.write(master, b'r')
        assert b'BOUND=yes' in output, output[-6000:].decode(errors='replace')
        assert b'STATE=running' in output, output[-6000:].decode(errors='replace')
        detached_screen = render(bytes(output), columns=120, lines=30)
        os.write(master, b'\x1b'); read(0.3); os.write(master, b'\x1b')
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            read(0.4)
            if rows := runs():
                if all(row.get('state') != 'running' for row in rows.values()): break
        rows = runs()
        assert rows and all(row.get('state') != 'running' for row in rows.values()), rows
        record_evidence(f'h5-detached-{version}.json', {
            'host': version, 'bundle': str(bundle), 'runId': live[0]['runId'], 'attemptId': live[0]['attemptId'],
            'observation': obs.get(live[0]['attemptId']), 'detachedVisible': [line for line in detached_screen if line.strip()],
            'terminal': [{'attemptId': k, 'state': v.get('state')} for k, v in rows.items()],
        })
    finally:
        if process.poll() is None: process.send_signal(signal.SIGTERM)
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
        os.close(master)
print('H5_DETACHED_PASS')
