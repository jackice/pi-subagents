import hashlib
import json
import os
import pty
import select
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path

from pty_support import record_evidence, use_pty_helpers

use_pty_helpers('screen', 'terminal')
from screen import render  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)

repo = Path(__file__).resolve().parents[2]
probe = repo / 'tests/pty/h0-observability-probe.ts'
session_id = 'h0-fixed-session'


def attempt(run_id, attempt_id, task, output, ended_at, session='h0-fixed-session', branch='root', state='succeeded'):
    return {
        'runId': run_id,
        'attemptId': attempt_id,
        'agentId': 'reviewer',
        'task': task,
        'mode': 'foreground',
        'state': state,
        'cwd': '/tmp/h0-fixture',
        'tools': ['read'],
        'queuedAt': ended_at - 2000,
        'startedAt': ended_at - 1000,
        'endedAt': ended_at,
        'output': output,
        'sessionId': session,
        'branchId': branch,
        'cleanup': 'confirmed',
        'usage': {'completeness': 'partial'},
        'revision': 3,
    }


def write_attempt(agent, value, content=None):
    directory = Path(agent) / 'subagents/runs' / value['runId'] / 'attempts' / value['attemptId']
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'run.json').write_text(content if content is not None else json.dumps(value, ensure_ascii=False, indent=2))


def tree_digest(root):
    entries = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in dirnames:
            entries.append(f'd {os.path.relpath(os.path.join(dirpath, name), root)}')
        for name in sorted(filenames):
            file = os.path.join(dirpath, name)
            info = os.lstat(file)
            with open(file, 'rb') as handle:
                digest = hashlib.sha256(handle.read()).hexdigest()
            entries.append(f'f {os.path.relpath(file, root)} {info.st_mtime_ns} {digest}')
    return entries


class Pty:
    def __init__(self, command, env, root, rows, cols):
        self.rows = rows
        self.cols = cols
        self.output = bytearray()
        self.master, slave = pty.openpty()
        import fcntl
        import struct
        import termios
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        self.process = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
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

    def wait(self, marker, timeout=15):
        deadline = time.monotonic() + timeout
        while marker not in self.output and time.monotonic() < deadline:
            self.read(0.2)
        if marker not in self.output:
            Path('/tmp/h0-fail.txt').write_text(self.dump(), encoding='utf-8')
        assert marker in self.output, self.dump()

    def dump(self):
        return self.output.decode(errors='replace')

    def send(self, data):
        os.write(self.master, data)

    def screen(self):
        return render(bytes(self.output), columns=self.cols, lines=self.rows)

    def close(self):
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        os.close(self.master)


def assert_list(screen):
    text = '\n'.join(screen)
    assert 'H0 old attempt A' in text, text
    assert 'H0 resumed attempt B' in text, text
    assert '1 unavailable' in text, text
    assert 'H0_A_RESULT' not in text, text
    assert 'Enter overview' in text, text


def assert_overview(screen):
    text = '\n'.join(screen)
    assert 'H0_A_RESULT' in text, text
    assert 'H0 old attempt A' in text, text
    assert 'H0_B_RESULT' not in text, text
    assert '/ Overview' in text, text
    assert 'Esc back' in text, text


with tempfile.TemporaryDirectory(prefix='h0-observability-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    home = root / 'home'
    home.mkdir()
    (agent / 'subagents/runtime').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))

    write_attempt(agent, attempt('run-shared', 'attempt-a', 'H0 old attempt A', 'H0_A_RESULT', 1_700_000_001_000))
    write_attempt(agent, attempt('run-shared', 'attempt-b', 'H0 resumed attempt B', 'H0_B_RESULT', 1_700_000_002_000))
    write_attempt(agent, attempt('run-other', 'attempt-other', 'H0 other session', 'H0_OTHER_RESULT', 1_700_000_003_000, session='other-session'))
    write_attempt(agent, attempt('run-corrupt', 'attempt-corrupt', 'H0 corrupt', '', 1_700_000_004_000), content='{ not json')
    pending = attempt('run-pending', 'attempt-pending', 'H0 pending', '', 1_700_000_005_000, state='running')
    pending.pop('endedAt')
    write_attempt(agent, pending)
    result_file = agent / 'subagents/runs/run-pending/attempts/attempt-pending/result.json'
    result_file.write_text(json.dumps({
        'version': 1, 'runId': 'run-pending', 'attemptId': 'attempt-pending',
        'output': 'H0_ADOPTED', 'usage': {'completeness': 'partial'},
    }))

    before = tree_digest(agent / 'subagents')
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color',
               PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
    tui = Pty([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
               '-ne', '-e', str(probe)], env, root, rows=30, cols=100)
    try:
        tui.read(2.0)
        tui.send(b'/h0-subagents\r')
        tui.wait(b'H0_PROBE_READY')
        tui.wait(b'H0 resumed attempt B')
        tui.wait(b'H0 old attempt A')
        list_screen = tui.screen()
        assert_list(list_screen)

        tui.send(b'\x1b[B')
        tui.read(0.3)
        tui.send(b'\r')
        tui.wait(b'H0_A_RESULT')
        overview_screen = tui.screen()
        assert_overview(overview_screen)

        tui.send(b'\x1b')
        tui.read(0.6)
        back_screen = tui.screen()
        assert_list(back_screen)

        tui.send(b'\x1b')
        tui.read(0.4)
    finally:
        tui.close()

    after = tree_digest(agent / 'subagents')
    assert after == before, ('observation wrote to the run store', set(after) ^ set(before))

    report = {
        'host': version,
        'sessionId': session_id,
        'probe': 'tests/pty/h0-observability-probe.ts',
        'rows': 30,
        'columns': 100,
        'selectedAttempt': 'run-shared/attempt-a',
        'listVisible': [line for line in list_screen if line.strip()],
        'overviewVisible': [line for line in overview_screen if line.strip()],
        'backVisible': [line for line in back_screen if line.strip()],
        'zeroWrite': True,
        'corruptRecords': 1,
        'pendingResultNotAdopted': True,
    }
    record_evidence(f'h0-observability-{version}.json', report)
print('H0_OBSERVABILITY_PASS')
