import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from pty_support import record_evidence

pi = os.environ.get('PI_BIN') or shutil.which('pi') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
repo = Path(__file__).resolve().parents[2]
candidates = repo / 'docs/hardening/ui-conformance/candidates'
old_tgz = candidates / 'jackice-pi-subagents-0.3.0.tgz'
current_tgz = candidates / 'jackice-pi-subagents-0.3.7.tgz'
ui_tgz = candidates / 'jackice-pi-ui-0.11.3.tgz'
session_id = 'q28-rollback-session'


def install(agent, package_tgz):
    subprocess.run(['npm', 'install', '--prefix', str(agent / 'npm'), '--no-package-lock', '--no-audit', '--no-fund', str(package_tgz), str(ui_tgz)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def run_host(agent, home, root, socket, session):
    command = ' '.join([
        'env', f'HOME={home}', f'PI_CODING_AGENT_DIR={agent}', 'PI_TELEMETRY=0', 'TERM=screen-256color',
        pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id,
    ])
    subprocess.run(['tmux', '-L', socket, 'new-session', '-d', '-s', 'q28', '-x', '120', '-y', '30', command], check=True, cwd=root)
    try:
        time.sleep(3.0)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q28', '/subagents dashboard'], check=True)
        time.sleep(0.4)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q28', 'Enter'], check=True)
        time.sleep(1.8)
        return subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-S', '-100', '-t', 'q28'], capture_output=True, text=True, check=True).stdout
    finally:
        subprocess.run(['tmux', '-L', socket, 'kill-server'], capture_output=True)


with tempfile.TemporaryDirectory(prefix='q28-rollback-') as directory:
    root = Path(directory); agent = root / 'agent'; home = root / 'home'
    home.mkdir(); (agent / 'subagents/runtime').mkdir(parents=True); (agent / 'subagents/runtime-v2/admissions').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True); (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'quietStartup': True, 'packages': ['npm:@jackice/pi-subagents']}, ensure_ascii=False))
    session = agent / 'subagents/sessions/q28.jsonl'
    session.write_text(json.dumps({'type': 'session', 'id': 'q28-native', 'parentId': None, 'timestamp': 'x', 'cwd': '/tmp'}) + '\n' + json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': 'Q28 ROLLBACK 中文任务'}}) + '\n')
    run = {
        'runId': 'run-rollback', 'attemptId': 'attempt-rollback', 'agentId': 'reviewer', 'task': 'Q28 ROLLBACK 中文任务',
        'mode': 'foreground', 'state': 'succeeded', 'cwd': '/tmp', 'tools': ['read'],
        'queuedAt': 1_700_000_000_000, 'startedAt': 1_700_000_001_000, 'endedAt': 1_700_000_002_000,
        'output': 'ROLLBACK_RESULT', 'sessionId': session_id, 'branchId': 'root', 'cleanup': 'confirmed',
        'usage': {'completeness': 'partial', 'input': 10, 'output': 5, 'modelRequests': 1},
        'modelInfo': {'resolved': {'provider': 'openai', 'modelId': 'actual', 'thinkingLevel': 'high'}},
        'sessionPath': str(session),
        'observation': {'sessionPath': str(session), 'nativeSessionId': 'q28-native', 'startAnchor': None, 'genesis': True, 'endAnchor': 'u1', 'coverage': 'exact'},
        'revision': 2,
    }
    target = agent / 'subagents/runs/run-rollback/attempts/attempt-rollback'
    target.mkdir(parents=True, exist_ok=True)
    (target / 'run.json').write_text(json.dumps(run, ensure_ascii=False, indent=2))
    install(agent, old_tgz)
    old_pane = run_host(agent, home, root, f'q28-old-{os.getpid()}', 'old')
    assert 'run-rollback' in old_pane or 'reviewer' in old_pane or 'ROLLBACK' in old_pane, old_pane
    install(agent, current_tgz)
    new_pane = run_host(agent, home, root, f'q28-new-{os.getpid()}', 'new')
    assert '[1 Runs]' in new_pane and 'reviewer' in new_pane, new_pane
    record_evidence('q28-rollback.json', {
        'host': version,
        'tmux': subprocess.run(['tmux', '-V'], capture_output=True, text=True, check=True).stdout.strip(),
        'old': old_pane.splitlines(),
        'current': new_pane.splitlines(),
    })
print('Q28_ROLLBACK_PASS')
