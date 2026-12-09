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
from wcwidth import wcswidth
use_pty_helpers('screen')
from screen import render

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)
repo = Path(__file__).resolve().parents[2]
bundle = Path(os.environ.get('H4_BUNDLE') or repo / 'bundle/index.js')
session_id = 'h4-matrix-session'


def attempt(run_id, attempt_id, agent_id, state, ended_at):
    return {
        'runId': run_id, 'attemptId': attempt_id, 'agentId': agent_id, 'task': f'{agent_id} task',
        'mode': 'foreground', 'state': state, 'cwd': '/tmp/h4', 'tools': ['read'],
        'queuedAt': ended_at - 2, 'startedAt': ended_at - 1, 'endedAt': ended_at,
        'output': f'{agent_id.upper()} RESULT', 'sessionId': session_id, 'branchId': 'root',
        'cleanup': 'confirmed', 'usage': {'completeness': 'partial'}, 'revision': 1,
    }


def write(agent, value):
    directory = Path(agent) / 'subagents/runs' / value['runId'] / 'attempts' / value['attemptId']
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'run.json').write_text(json.dumps(value, ensure_ascii=False, indent=2))


with tempfile.TemporaryDirectory(prefix='h4-matrix-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'
    home.mkdir(); (agent / 'subagents/runtime').mkdir(parents=True); (agent / 'subagents/runtime-v2/admissions').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True); (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))
    session = agent / 'subagents/sessions/h4-child.jsonl'
    session.write_text('\n'.join([
        json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': 'H4 TRANSCRIPT TEXT'}}),
        json.dumps({'type': 'message', 'id': 'a1', 'parentId': 'u1', 'timestamp': 'x', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'H4 ASSISTANT TEXT'}]}}),
    ]) + '\n')
    alpha = attempt('run-alpha', 'attempt-a', 'alpha', 'succeeded', 1_700_000_001_000); alpha['sessionPath'] = str(session); write(agent, alpha)
    beta = attempt('run-beta', 'attempt-b', 'beta', 'failed', 1_700_000_002_000); beta['sessionPath'] = str(session); beta['error'] = 'boom'; write(agent, beta)
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')

    reports = []
    for columns, rows in [(40, 12), (64, 18), (80, 24), (120, 30), (240, 60)]:
        master, slave = pty.openpty(); fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
        process = subprocess.Popen([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
                                    '-ne', '-e', str(bundle)], stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
        os.close(slave); output = bytearray()

        def read(seconds):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.1)[0]:
                    try: data = os.read(master, 65536)
                    except OSError: return
                    if not data: return
                    output.extend(data)

        def wait(marker, timeout=15):
            deadline = time.monotonic() + timeout
            while marker not in output and time.monotonic() < deadline: read(0.2)
            assert marker in output, output[-4000:].decode(errors='replace')

        try:
            read(2.0); os.write(master, b'/subagents\r')
            wait(b'Subagents / Runs')
            runs = render(bytes(output), columns=columns, lines=rows)
            assert all(wcswidth(line) <= columns for line in runs), (columns, runs)
            assert any('[Runs]' in line for line in runs), (columns, runs)
            screens = {'runs': [line.rstrip() for line in runs if line.strip()]}
            if columns >= 80:
                os.write(master, b'\r')
                wait(b'Subagents / Overview')
                os.write(master, b'\x1b[F')
                read(0.3)
                os.write(master, b'd')
                os.write(master, b'\x1b[F')
                wait(b'RUNTIME DETAILS')
                screens['details'] = [line.rstrip() for line in render(bytes(output), columns=columns, lines=rows) if line.strip()]
                os.write(master, b'\x1b')
                read(0.4)
            read(0.6)
            if columns >= 120:
                os.write(master, b't')
                wait(b'Subagents / Transcript')
                wait(b'H4 TRANSCRIPT TEXT')
                transcript = render(bytes(output), columns=columns, lines=rows)
                assert all(wcswidth(line) <= columns for line in transcript), (columns, transcript)
                screens['transcript'] = [line.rstrip() for line in transcript if line.strip()]
                os.write(master, b'\x1b'); read(0.3)
            reports.append({'columns': columns, 'rows': rows, 'screens': screens})
        finally:
            if process.poll() is None: process.send_signal(signal.SIGTERM)
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
            os.close(master)
    record_evidence(f'h4-matrix-{version}.json', {'host': version, 'bundle': str(bundle), 'sizes': reports})
print('H4_MATRIX_PASS')
