import hashlib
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
bundle = Path(os.environ.get('H3_BUNDLE') or repo / 'bundle/index.js')
session_id = 'h3-fixed-session'


def attempt(run_id, attempt_id, agent_id, task, state, ended_at):
    return {
        'runId': run_id, 'attemptId': attempt_id, 'agentId': agent_id, 'task': task,
        'mode': 'foreground', 'state': state, 'cwd': '/tmp/h3-fixture', 'tools': ['read'],
        'queuedAt': ended_at - 2, 'startedAt': ended_at - 1, 'endedAt': ended_at,
        'output': f'{agent_id.upper()}_RESULT', 'sessionId': session_id, 'branchId': 'root',
        'cleanup': 'confirmed', 'usage': {'completeness': 'partial'}, 'revision': 1,
        **({'error': 'boom'} if state == 'failed' else {}),
    }


def write(agent, value):
    directory = Path(agent) / 'subagents/runs' / value['runId'] / 'attempts' / value['attemptId']
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'run.json').write_text(json.dumps(value, ensure_ascii=False, indent=2))


def digest(root):
    entries = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in dirnames:
            entries.append(f'd {os.path.relpath(os.path.join(dirpath, name), root)}')
        for name in sorted(filenames):
            file = os.path.join(dirpath, name)
            with open(file, 'rb') as handle:
                entries.append(f'f {os.path.relpath(file, root)} {hashlib.sha256(handle.read()).hexdigest()}')
    return entries


with tempfile.TemporaryDirectory(prefix='h3-hub-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    home = root / 'home'
    home.mkdir()
    (agent / 'subagents/runtime').mkdir(parents=True)
    (agent / 'subagents/runtime-v2/admissions').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True)
    (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))
    session_file = agent / 'subagents/sessions/h3-child.jsonl'
    session_file.write_text('\n'.join([
        json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': 'H3 TRANSCRIPT TEXT'}}),
        json.dumps({'type': 'message', 'id': 'a1', 'parentId': 'u1', 'timestamp': 'x', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'H3 ASSISTANT TEXT'}]}}),
    ]) + '\n')
    alpha = attempt('run-alpha', 'attempt-a', 'alpha', 'H3_DASHBOARD_TASK', 'succeeded', 1_700_000_001_000)
    alpha['sessionPath'] = str(session_file)
    write(agent, alpha)
    beta = attempt('run-beta', 'attempt-b', 'beta', 'H3_SECOND_TASK', 'failed', 1_700_000_002_000)
    beta['sessionPath'] = str(session_file)
    write(agent, beta)
    before = digest(agent / 'subagents')
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
    process = subprocess.Popen([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
                                '-ne', '-e', str(bundle)], stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
    os.close(slave)
    output = bytearray()

    def read(seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.1)[0]:
                try:
                    data = os.read(master, 65536)
                except OSError:
                    return
                if not data:
                    return
                output.extend(data)

    def wait(marker, timeout=15):
        deadline = time.monotonic() + timeout
        while marker not in output and time.monotonic() < deadline:
            read(0.2)
        assert marker in output, output[-6000:].decode(errors='replace')

    def screen():
        return render(bytes(output), columns=120, lines=30)

    try:
        read(2.0)
        os.write(master, b'/subagents\r')
        wait(b'Subagents / Runs')
        wait(b'alpha')
        runs = screen()
        assert sum('╭─ Subagents' in line for line in runs) == 1, runs
        os.write(master, b't')
        wait(b'Subagents / Transcript')
        wait(b'H3 TRANSCRIPT TEXT')
        transcript = screen()
        os.write(master, b'\x1b')
        read(0.5)
        os.write(master, b'\r')
        wait(b'Subagents / Overview')
        wait(b'H3_DASHBOARD_TASK')
        overview = screen()
        assert any('╭─ Subagents' in line for line in overview), overview
        assert any('Runtime details' in line for line in overview), overview
        os.write(master, b'd')
        wait(b'RUNTIME DETAILS')
        expanded = screen()
        os.write(master, b'd')
        read(0.3)
        os.write(master, b'\x1b')
        read(0.6)
        back = screen()
        assert any('Subagents / Runs' in line for line in back), back
        os.write(master, b'\x1b')
        read(0.4)
    finally:
        if process.poll() is None:
            process.send_signal(signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        os.close(master)
    after = digest(agent / 'subagents')
    assert after == before, ('observation wrote to the run store', set(after) ^ set(before))
    record_evidence(f'h3-hub-{version}.json', {
        'host': version, 'bundle': str(bundle), 'rows': 30, 'columns': 120,
        'runsVisible': [line for line in runs if line.strip()],
        'overviewVisible': [line for line in overview if line.strip()],
        'expandedVisible': [line for line in expanded if line.strip()],
        'backVisible': [line for line in back if line.strip()],
        'transcriptVisible': [line for line in transcript if line.strip()],
        'zeroWrite': True,
    })
print('H3_HUB_PASS')
