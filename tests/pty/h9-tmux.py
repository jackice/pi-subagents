import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

from pty_support import record_evidence

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)
repo = Path(__file__).resolve().parents[2]
bundle = Path(os.environ.get('H9_BUNDLE') or repo / 'bundle/index.js')
session_id = 'h9-tmux-session'


def attempt(run_id, attempt_id, agent_id, ended_at):
    return {
        'runId': run_id, 'attemptId': attempt_id, 'agentId': agent_id, 'task': f'{agent_id} task',
        'mode': 'foreground', 'state': 'succeeded', 'cwd': '/tmp/h9', 'tools': ['read'],
        'queuedAt': ended_at - 2, 'startedAt': ended_at - 1, 'endedAt': ended_at,
        'output': f'{agent_id.upper()} RESULT', 'sessionId': session_id, 'branchId': 'root',
        'cleanup': 'confirmed', 'usage': {'completeness': 'partial'}, 'revision': 1,
    }


def write(agent, value, session):
    directory = Path(agent) / 'subagents/runs' / value['runId'] / 'attempts' / value['attemptId']
    directory.mkdir(parents=True, exist_ok=True)
    value = {**value, 'sessionPath': str(session)}
    (directory / 'run.json').write_text(json.dumps(value, ensure_ascii=False))


with tempfile.TemporaryDirectory(prefix='h9-tmux-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'
    home.mkdir(); (agent / 'subagents/runtime').mkdir(parents=True); (agent / 'subagents/runtime-v2/admissions').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True); (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}))
    session = agent / 'subagents/sessions/h9.jsonl'
    session.write_text('\n'.join([
        json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': 'H9 TMUX TRANSCRIPT'}}),
    ]) + '\n')
    write(agent, attempt('run-a', 'attempt-a', 'alpha', 1_700_000_001_000), session)
    socket = f'h9-{os.getpid()}'
    command = ' '.join([
        'env', f'HOME={home}', f'PI_CODING_AGENT_DIR={agent}', 'PI_TELEMETRY=0', 'TERM=screen-256color',
        str(pi), '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id, '-ne', '-e', str(bundle),
    ])
    subprocess.run(['tmux', '-L', socket, 'new-session', '-d', '-s', 'h9', '-x', '120', '-y', '30', command], check=True, cwd=root)
    try:
        time.sleep(3.0)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'h9', '/subagents'], check=True)
        time.sleep(0.4)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'h9', 'Enter'], check=True)
        time.sleep(1.5)
        runs = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'h9'], capture_output=True, text=True, check=True).stdout
        assert 'Subagents / Runs' in runs, runs
        assert 'alpha' in runs, runs
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'h9', 't'], check=True)
        time.sleep(1.2)
        transcript = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'h9'], capture_output=True, text=True, check=True).stdout
        assert 'Subagents / Transcript' in transcript, transcript
        assert 'H9 TMUX TRANSCRIPT' in transcript, transcript
        record_evidence(f'h9-tmux-{version}.json', {
            'host': version, 'tmux': subprocess.run(['tmux', '-V'], capture_output=True, text=True, check=True).stdout.strip(),
            'bundle': str(bundle), 'runs': [line for line in runs.splitlines() if line.strip()],
            'transcript': [line for line in transcript.splitlines() if line.strip()],
        })
    finally:
        subprocess.run(['tmux', '-L', socket, 'kill-server'], capture_output=True)
print('H9_TMUX_PASS')
