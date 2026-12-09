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
from screen import render  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)
repo = Path(__file__).resolve().parents[2]
bundle = Path(os.environ.get('H5_BUNDLE') or repo / 'bundle/index.js')
probe = repo / 'tests/pty/h5-busy-probe.ts'
child_provider = repo / 'tests/pty/h5-child-provider.ts'
session_id = 'h5-resume-session'


class Session:
    def __init__(self, env, root, log):
        self.env = env
        self.root = root
        self.log = log
        self.output = bytearray()
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
        self.process = subprocess.Popen(
            [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
             '-ne', '-e', str(bundle), '-e', str(probe), '--model', 'h5/local', '--tools', 'task'],
            stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
        os.close(slave)

    def read(self, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if select.select([self.master], [], [], 0.1)[0]:
                try:
                    data = os.read(self.master, 65536)
                except OSError:
                    return
                if not data:
                    return
                self.output.extend(data)

    def wait(self, marker, timeout=20):
        deadline = time.monotonic() + timeout
        while marker not in self.output and time.monotonic() < deadline:
            self.read(0.2)
        assert marker in self.output, self.output[-6000:].decode(errors='replace')

    def entries(self):
        if not self.log.is_file():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines() if line.strip()]

    def wait_log(self, predicate, timeout=20):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            entries = self.entries()
            if any(predicate(entry) for entry in entries):
                return entries
            self.read(0.2)
        assert False, self.output[-6000:].decode(errors='replace')

    def screen(self, columns=120, lines=30):
        return render(bytes(self.output), columns=columns, lines=lines)

    def close(self):
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        os.close(self.master)


with tempfile.TemporaryDirectory(prefix='h5-resume-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    home = root / 'home'
    home.mkdir()
    (agent / 'agents').mkdir(parents=True)
    (agent / 'agents/h5-worker.md').write_text(
        '---\nname: h5-worker\ndescription: H5 worker\ntools: read\nextensions: h5-child-provider\n---\nWork slowly.\n')
    (agent / 'settings.json').write_text(json.dumps({
        'theme': 'dark',
        'subagents': {'allowedExtensions': {'h5-child-provider': {'entry': str(child_provider)}}},
    }))
    (root / 'h5-child-fixture.txt').write_text('H5_CHILD_FIXTURE\n')
    (root / 'h5-child-fixture-2.txt').write_text('H5_CHILD_FIXTURE_2\n')
    base_env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent),
                    PI_TELEMETRY='0', H5_SESSIONS=str(agent / 'subagents/sessions'), H5_RUNS=str(agent / 'subagents/runs'),
                    H5_CHILD_READ=str(root))
    run_dir = agent / 'subagents/runs'

    # Phase A: complete a resumable run.
    log_a = root / 'a.jsonl'
    a = Session({**base_env, 'H5_LOG': str(log_a), 'H5_CHILD_LOG': str(log_a)}, root, log_a)
    try:
        a.read(2.5)
        a.output.clear()
        os.write(a.master, b'Run H5\r')
        a.wait_log(lambda entry: entry['event'] == 'tool_start' and entry.get('tool') == 'task')
        a.wait(b'H5_PARENT_DONE', timeout=45)
        entries = a.wait_log(lambda entry: entry['event'] == 'agent_end', timeout=20)
    finally:
        a.close()

    rows_dir = next(p for p in run_dir.iterdir() if (p / 'attempts').is_dir())
    attempts = {p.name: json.loads((p / 'run.json').read_text()) for p in (rows_dir / 'attempts').iterdir() if (p / 'run.json').is_file()}
    assert len(attempts) == 1, attempts
    first = next(iter(attempts.values()))
    assert first['state'] == 'failed', first
    run_id = first['runId']
    attempt_a = first['attemptId']
    session_a = first['observation']['sessionPath']

    # Phase B: confirm cleanup, resume the exact run, observe B while running.
    log_b = root / 'b.jsonl'
    b = Session({**base_env, 'H5_LOG': str(log_b), 'H5_CHILD_LOG': str(log_b)}, root, log_b)
    try:
        b.read(2.5)
        b.output.clear()
        os.write(b.master, f'/subagents confirm {run_id}\r'.encode())
        b.wait(b'cleanup confirmed for', timeout=15)
        b.output.clear()
        os.write(b.master, f'/subagents resume {run_id} second-child-task\r'.encode())

        def attempts_now():
            return {p.name: json.loads((p / 'run.json').read_text()) for p in (rows_dir / 'attempts').iterdir() if (p / 'run.json').is_file()}

        deadline = time.monotonic() + 30
        live = None
        while time.monotonic() < deadline:
            b.read(0.3)
            rows = attempts_now()
            live = next((row for row in rows.values() if row.get('state') == 'running'), None)
            if len(rows) == 2 and live is not None:
                break
        assert live is not None, attempts_now()
        assert live['attemptId'] != attempt_a
        assert live['observation']['sessionPath'] == session_a, live

        os.write(b.master, b'\x1bg')
        b.wait(b'H5_BUSY_OVERLAY')
        os.write(b.master, b't')
        b.wait(b'H5_TRANSCRIPT_PROBE')
        os.write(b.master, b'r')
        deadline = time.monotonic() + 15
        while b'ATTEMPTS=2' not in b.output and time.monotonic() < deadline:
            b.read(0.3)
            os.write(b.master, b'r')
        assert b'ATTEMPTS=2' in b.output, b.output[-6000:].decode(errors='replace')
        assert b'BOUND=yes' in b.output, b.output[-6000:].decode(errors='replace')
        assert Path(session_a).name.encode() in b.output, b.output[-6000:].decode(errors='replace')
        resumed = b.screen()
        os.write(b.master, b'\x1b')
        b.read(0.3)
        os.write(b.master, b'\x1b')

        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            b.read(0.3)
            rows = attempts_now()
            if len(rows) == 2 and all(row.get('state') != 'running' for row in rows.values()):
                break
        rows = attempts_now()
        assert len(rows) == 2 and all(row.get('state') != 'running' for row in rows.values()), rows
        assert {row['observation']['sessionPath'] for row in rows.values()} == {session_a}, rows
        assert {row['attemptId'] for row in rows.values()} == {attempt_a, live['attemptId']}, rows
    finally:
        b.close()

    record_evidence(f'h5-resume-{version}.json', {
        'host': version,
        'bundle': str(bundle),
        'runId': run_id,
        'attemptA': attempt_a,
        'attemptB': live['attemptId'],
        'sharedSession': session_a,
        'attemptsRetained': 2,
        'resumedVisible': [line for line in resumed if line.strip()],
        'phaseALog': a.entries() if 'a' in dir() else [],
        'phaseBLog': b.entries(),
    })
print('H5_RESUME_PASS')
