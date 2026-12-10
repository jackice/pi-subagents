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


class Pi:
    def __init__(self, env, root):
        self.output = bytearray()
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
        managed = os.environ.get('H5_MANAGED_INSTALL') == '1'
        discovery = ['-e', str(probe)] if managed else ['-ne', '-e', str(bundle), '-e', str(probe)]
        self.process = subprocess.Popen(
            [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
             *discovery, '--model', 'h5/local', '--tools', 'task'],
            stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
        os.close(slave)

    def read(self, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if select.select([self.master], [], [], 0.1)[0]:
                try: data = os.read(self.master, 65536)
                except OSError: return
                if not data: return
                self.output.extend(data)

    def wait(self, marker, timeout=20):
        deadline = time.monotonic() + timeout
        while marker not in self.output and time.monotonic() < deadline: self.read(0.2)
        assert marker in self.output, self.output[-6000:].decode(errors='replace')

    def send(self, data):
        os.write(self.master, data)

    def kill(self):
        if self.process.poll() is None: self.process.send_signal(signal.SIGTERM)
        try: self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill(); self.process.wait(timeout=5)
        os.close(self.master)

    def screen(self):
        return render(bytes(self.output), columns=120, lines=30)


with tempfile.TemporaryDirectory(prefix='h5-detached-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'; log = root / 'log.jsonl'
    home.mkdir(); (agent / 'agents').mkdir(parents=True)
    (agent / 'agents/h5-worker.md').write_text('---\nname: h5-worker\ndescription: H5 worker\ntools: read\n---\nWork slowly.\n')
    settings = {'theme': 'dark'}
    if os.environ.get('H5_MANAGED_INSTALL') == '1':
        managed_npm = os.environ.get('H5_MANAGED_NPM')
        assert managed_npm, 'H5_MANAGED_NPM is required for managed install'
        os.symlink(managed_npm, agent / 'npm', target_is_directory=True)
        settings['packages'] = ['npm:@jackice/pi-subagents']
    (agent / 'settings.json').write_text(json.dumps(settings))
    (root / 'h5-child-fixture.txt').write_text('H5_CHILD_FIXTURE\n')
    (root / 'h5-child-fixture-2.txt').write_text('H5_CHILD_FIXTURE_2\n')
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent),
               PI_TELEMETRY='0', H5_LOG=str(log), H5_SESSIONS=str(agent / 'subagents/sessions'),
               H5_RUNS=str(agent / 'subagents/runs'), H5_CHILD_READ=str(root),
               PI_SUBAGENTS_TEST_HOOKS='1', PI_SUBAGENTS_TEST_PROVIDER_MODULE=str(provider), H5_MODE='background')

    def runs():
        base = agent / 'subagents/runs'; found = {}
        if not base.is_dir(): return found
        for run_dir in base.iterdir():
            attempts = run_dir / 'attempts'
            if not attempts.is_dir(): continue
            for attempt in attempts.iterdir():
                file = attempt / 'run.json'
                if file.is_file(): found[attempt.name] = json.loads(file.read_text())
        return found

    def observations():
        base = agent / 'subagents/runs'
        files = list(base.glob('*/attempts/*/observation.json')) if base.is_dir() else []
        return {f.parent.name: json.loads(f.read_text()) for f in files}

    first = Pi(env, root)
    try:
        first.read(2.5)
        first.send(b'Run H5 detached\r')
        first.wait(b'H5_BG_DONE', timeout=30)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            first.read(0.4)
            if observations() and any(row.get('state') == 'running' for row in runs().values()): break
        live = [row for row in runs().values() if row.get('state') == 'running']
        obs = observations()
        assert live and obs, (runs(), first.output[-3000:].decode(errors='replace'))
        run_id = live[0]['runId']; attempt_id = live[0]['attemptId']
        session_path = obs[attempt_id]['sessionPath']
        first.send(b'\x1bg'); first.wait(b'H5_BUSY_OVERLAY')
        first.send(b't'); first.wait(b'H5_TRANSCRIPT_PROBE')
        first.send(b'r')
        deadline = time.monotonic() + 10
        while b'BOUND=yes' not in first.output and time.monotonic() < deadline:
            first.read(0.3); first.send(b'r')
        assert b'BOUND=yes' in first.output, first.output[-6000:].decode(errors='replace')
    finally:
        first.kill()

    # Parent restarted while the detached runner keeps running.
    second = Pi(env, root)
    try:
        second.read(3.0)
        assert any(row.get('state') == 'running' for row in runs().values()), runs()
        second.send(b'\x1bg'); second.wait(b'H5_BUSY_OVERLAY')
        second.send(b't'); second.wait(b'H5_TRANSCRIPT_PROBE')
        second.send(b'r')
        deadline = time.monotonic() + 15
        while b'STATE=running' not in second.output and time.monotonic() < deadline:
            second.read(0.3); second.send(b'r')
        assert b'BOUND=yes' in second.output, second.output[-6000:].decode(errors='replace')
        assert b'STATE=running' in second.output, second.output[-6000:].decode(errors='replace')
        assert Path(session_path).name.encode() in second.output
        assert attempt_id.encode() in second.output
        reattached = second.screen()
        second.send(b'\x1b'); second.read(0.3); second.send(b'\x1b')
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            second.read(0.4)
            if rows := runs():
                if all(row.get('state') != 'running' for row in rows.values()): break
        rows = runs()
        assert rows and all(row.get('state') != 'running' for row in rows.values()), rows
        record_evidence(f'h5-detached-{version}.json', {
            'host': version, 'bundle': str(bundle), 'runId': run_id, 'attemptId': attempt_id,
            'sharedSession': session_path, 'reattachedVisible': [line for line in reattached if line.strip()],
            'terminal': [{'attemptId': k, 'state': v.get('state')} for k, v in rows.items()],
            'note': 'phase A parent killed; phase B new process reattached and observed the same detached attempt',
        })
    finally:
        second.kill()
print('H5_DETACHED_PASS')
