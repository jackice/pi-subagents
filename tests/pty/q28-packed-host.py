import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

repo = Path(__file__).resolve().parents[2]
candidates = repo / 'docs/hardening/ui-conformance/candidates'
old_tgz = candidates / 'jackice-pi-subagents-0.3.0.tgz'
current_tgz = candidates / 'jackice-pi-subagents-0.3.14.tgz'
ui_tgz = candidates / 'jackice-pi-ui-0.11.7.tgz'
session_id = 'q28-packed-session'
pi18 = shutil.which('pi') or 'pi'


def npm_install(prefix, packages):
    subprocess.run(['npm', 'install', '--prefix', str(prefix), '--no-package-lock', '--no-audit', '--no-fund', *map(str, packages)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def seed(agent):
    (agent / 'subagents/runtime').mkdir(parents=True)
    (agent / 'subagents/runtime-v2/admissions').mkdir(parents=True)
    (agent / 'subagents/runs').mkdir(parents=True)
    (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({
        'quietStartup': True,
        'packages': [
            'npm:@jackice/pi-subagents',
            'npm:@jackice/pi-session-todo',
            'npm:@jackice/pi-tool-ui',
            'npm:@jackice/pi-prompt',
        ],
    }, ensure_ascii=False))
    session = agent / 'subagents/sessions/q28.jsonl'
    session.write_text(json.dumps({'type': 'session', 'id': 'q28-native', 'parentId': None, 'timestamp': 'x', 'cwd': '/tmp'}) + '\n' + json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': 'Q28 PACKED 中文任务'}}) + '\n')
    run = {
        'runId': 'run-packed', 'attemptId': 'attempt-packed', 'agentId': 'reviewer', 'task': 'Q28 PACKED 中文任务',
        'mode': 'foreground', 'state': 'succeeded', 'cwd': '/tmp', 'tools': ['read'],
        'queuedAt': 1_700_000_000_000, 'startedAt': 1_700_000_001_000, 'endedAt': 1_700_000_002_000,
        'output': 'PACKED_RESULT', 'sessionId': session_id, 'branchId': 'root', 'cleanup': 'confirmed',
        'usage': {'completeness': 'partial', 'input': 10, 'output': 5, 'modelRequests': 1},
        'modelInfo': {'resolved': {'provider': 'openai', 'modelId': 'actual', 'thinkingLevel': 'high'}},
        'sessionPath': str(session),
        'observation': {'sessionPath': str(session), 'nativeSessionId': 'q28-native', 'startAnchor': None, 'genesis': True, 'endAnchor': 'u1', 'coverage': 'exact'},
        'revision': 2,
    }
    target = agent / 'subagents/runs/run-packed/attempts/attempt-packed'
    target.mkdir(parents=True)
    (target / 'run.json').write_text(json.dumps(run, ensure_ascii=False, indent=2))
    return session


def run_host(pi, agent, home, root, socket):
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
        time.sleep(2.0)
        return subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-S', '-100', '-t', 'q28'], capture_output=True, text=True, check=True).stdout
    finally:
        subprocess.run(['tmux', '-L', socket, 'kill-server'], capture_output=True)


with tempfile.TemporaryDirectory(prefix='q28-packed-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    home = root / 'home'
    home.mkdir()
    agent.mkdir()
    session = seed(agent)
    npm_install(agent / 'npm', [current_tgz, ui_tgz, '@jackice/pi-session-todo@0.1.3', '@jackice/pi-tool-ui@1.3.3', '@jackice/pi-prompt@0.4.2'])
    installed = json.loads((agent / 'npm/node_modules/@jackice/pi-subagents/package.json').read_text())
    assert installed['version'] == '0.3.14', installed['version']
    pi18_prefix = root / 'pi18'
    npm_install(pi18_prefix, ['@earendil-works/pi-coding-agent@1.8.0'])
    pi18 = str(pi18_prefix / 'node_modules/.bin/pi')
    pi161_prefix = root / 'pi161'
    npm_install(pi161_prefix, ['@earendil-works/pi-coding-agent@1.6.1'])
    pi161 = pi161_prefix / 'node_modules/.bin/pi'

    current_pane = run_host(pi18, agent, home, root, f'q28-packed-current-{os.getpid()}')
    assert '[1 Runs]' in current_pane and 'reviewer' in current_pane, current_pane

    npm_install(agent / 'npm', [old_tgz, ui_tgz])
    old_pane = run_host(pi18, agent, home, root, f'q28-packed-old-{os.getpid()}')
    assert 'reviewer' in old_pane or 'run-packed' in old_pane, old_pane

    npm_install(agent / 'npm', [current_tgz, ui_tgz])
    forward_pane = run_host(pi18, agent, home, root, f'q28-packed-forward-{os.getpid()}')
    assert '[1 Runs]' in forward_pane and 'reviewer' in forward_pane, forward_pane

    min_pane = run_host(str(pi161), agent, home, root, f'q28-packed-161-{os.getpid()}')
    assert '[1 Runs]' in min_pane and 'reviewer' in min_pane, min_pane

    html = root / 'export.html'
    subprocess.run(['env', f'HOME={home}', f'PI_CODING_AGENT_DIR={agent}', pi18, '--export', str(session), str(html)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert html.exists() and html.stat().st_size > 10_000

    evidence = {
        'candidate': {'file': current_tgz.name, 'version': installed['version'], 'sha256': subprocess.run(['shasum', '-a', '256', str(current_tgz)], capture_output=True, text=True, check=True).stdout.split()[0]},
        'host': {'pi18': subprocess.run([pi18, '--version'], capture_output=True, text=True, check=True).stdout.strip(), 'pi161': subprocess.run([str(pi161), '--version'], capture_output=True, text=True, check=True).stdout.strip(), 'tmux': subprocess.run(['tmux', '-V'], capture_output=True, text=True, check=True).stdout.strip()},
        'mixed': ['@jackice/pi-session-todo@0.1.3', '@jackice/pi-tool-ui@1.3.3', '@jackice/pi-prompt@0.4.2'],
        'current': current_pane.splitlines(),
        'old': old_pane.splitlines(),
        'forward': forward_pane.splitlines(),
        'min_pi': min_pane.splitlines(),
        'html_bytes': html.stat().st_size,
    }
    (repo / 'docs/evidence/q28/q28-packed-host.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + '\n')
print('Q28_PACKED_HOST_PASS')
