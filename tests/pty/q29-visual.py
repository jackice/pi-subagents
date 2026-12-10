import contextlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from pty_support import record_evidence

try:
    from wcwidth import wcswidth
except ImportError:
    def wcswidth(text):
        return len(text)

pi = os.environ.get('PI_BIN') or shutil.which('pi') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
repo = Path(__file__).resolve().parents[2]
bundle = Path(os.environ.get('Q29_BUNDLE') or repo / 'bundle/index.js')
session_id = 'q29-visual-session'
shift = int(time.time() * 1000) - 1_700_000_010_000


def attempt(run_id, attempt_id, agent_id, state, ended_at, task, model='openai-codex/gpt-6-luna', thinking='high'):
    return {
        'runId': run_id, 'attemptId': attempt_id, 'agentId': agent_id, 'task': task,
        'mode': 'background' if agent_id in ('worker', 'reviewer') else 'foreground', 'state': state,
        'cwd': '/tmp/q29/很长的路径/中文项目', 'tools': ['read', 'bash'],
        'queuedAt': ended_at - 5000 + shift, 'startedAt': ended_at - 4000 + shift,
        **({} if state in ('queued', 'running') else {'endedAt': ended_at + shift}),
        'output': f'{agent_id} 的结果：\n中文结果行\n' + 'x' * 160,
        'error': '模拟失败原因' if state == 'failed' else None,
        'sessionId': session_id, 'branchId': 'root', 'cleanup': 'confirmed',
        'usage': {'completeness': 'partial', 'input': 35751, 'output': 2187, 'modelRequests': 7},
        'modelInfo': {'configured': {'model': 'openai/configured', 'thinking': 'medium'},
                      'resolved': {'provider': 'openai-codex', 'modelId': 'gpt-6-luna', 'thinkingLevel': thinking},
                      'observed': {'provider': 'openai-codex', 'modelId': 'gpt-6-luna'}},
        'revision': 1,
    }


def write(agent, value):
    directory = Path(agent) / 'subagents/runs' / value['runId'] / 'attempts' / value['attemptId']
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'run.json').write_text(json.dumps(value, ensure_ascii=False, indent=2))


def strip_ansi(text):
    return re.sub(r'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07', '', text)


persistent = os.environ.get('Q29_DIR')
directory_context = tempfile.TemporaryDirectory(prefix='q29-visual-') if not persistent else contextlib.nullcontext(persistent)
with directory_context as directory:
    root = Path(directory); root.mkdir(parents=True, exist_ok=True); agent = root / 'agent'; home = root / 'home'
    home.mkdir(exist_ok=True)
    (agent / 'subagents/runs').mkdir(parents=True); (agent / 'subagents/sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark'}, ensure_ascii=False))
    (home / '.tmux.conf').write_text('\n'.join([
        'set -g default-terminal "screen-256color"',
        'set -g status-style "bg=#1e1e2e,fg=#cdd6f4"',
        'set -g window-style "bg=#1e1e2e"',
        'set -g pane-border-style "fg=#6c7086"',
        'set -g pane-active-border-style "fg=#cba6f7"',
    ]) + '\n')
    session = agent / 'subagents/sessions/q29-child.jsonl'
    session.write_text('\n'.join([
        json.dumps({'type': 'session', 'id': 'q29-native', 'parentId': None, 'timestamp': 'x', 'cwd': '/tmp'}),
        json.dumps({'type': 'message', 'id': 'u1', 'parentId': None, 'timestamp': 'x', 'message': {'role': 'user', 'content': '请审查这次实现：中文任务与长路径 /tmp/q29/很长的路径/中文项目/src/组件.ts'}}),
        json.dumps({'type': 'message', 'id': 'a1', 'parentId': 'u1', 'timestamp': 'x', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': '我会检查实现并运行测试。'}]}}),
        json.dumps({'type': 'message', 'id': 'a2', 'parentId': 'a1', 'timestamp': 'x', 'message': {'role': 'assistant', 'content': [{'type': 'toolCall', 'id': 't1', 'name': 'bash', 'arguments': {'command': 'bun run test'}}]}}),
        json.dumps({'type': 'message', 'id': 'r1', 'parentId': 'a2', 'timestamp': 'x', 'message': {'role': 'toolResult', 'toolCallId': 't1', 'toolName': 'bash', 'content': 'PASS 中文输出'}}),
        json.dumps({'type': 'message', 'id': 'a3', 'parentId': 'r1', 'timestamp': 'x', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': '结论：FAIL，需要修复。'}]}}),
    ]) + '\n')
    runs = [
        attempt('run-1', 'attempt-1', 'reviewer', 'running', 1_700_000_009_000, '审查实现质量、测试与安全边界，包含很长的中文任务描述以及 src/ui/hub.ts 的细节。'),
        attempt('run-2', 'attempt-2', 'worker', 'queued', 1_700_000_008_000, '实现第一批变更'),
        attempt('run-3', 'attempt-3', 'reviewer', 'succeeded', 1_700_000_007_000, '审查规格', thinking='medium'),
        attempt('run-4', 'attempt-4', 'quality-reviewer', 'failed', 1_700_000_006_000, '审查质量（失败）'),
        attempt('run-5', 'attempt-5', 'worker', 'cancelled', 1_700_000_005_000, '取消的任务'),
        attempt('run-6', 'attempt-6', 'worker', 'interrupted', 1_700_000_004_000, '中断的任务'),
        attempt('run-7', 'attempt-old', 'reviewer', 'succeeded', 1_699_999_000_000, '同一 run 的旧 attempt'),
        attempt('run-7', 'attempt-new', 'reviewer', 'failed', 1_700_000_003_000, '同一 run 的新 attempt'),
        attempt('run-8', 'attempt-8', 'probe', 'succeeded', 1_700_000_002_000, '无工具纯文本任务'),
        attempt('run-9', 'attempt-9', 'reviewer', 'succeeded', 1_700_000_001_000, '另一批完成'),
    ]
    for value in runs:
        value['sessionPath'] = str(session)
        value['observation'] = {'sessionPath': str(session), 'nativeSessionId': 'q29-native', 'startAnchor': None, 'genesis': True, 'endAnchor': 'a3', 'coverage': 'exact'}
        write(agent, value)
    socket = f'q29-{os.getpid()}'
    command = ' '.join([
        'env', f'HOME={home}', f'PI_CODING_AGENT_DIR={agent}', 'PI_TELEMETRY=0', 'TERM=screen-256color',
        pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', session_id, '-ne', '-e', str(bundle),
        '; echo EXIT:0; sleep 10',
    ])
    subprocess.run(['tmux', '-L', socket, 'new-session', '-d', '-s', 'q29', '-x', '240', '-y', '60', command], check=True, cwd=root)
    try:
        time.sleep(3.0)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', '/subagents'], check=True)
        time.sleep(0.4)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Enter'], check=True)
        time.sleep(1.5)
        before = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-S', '-200', '-t', 'q29'], capture_output=True, text=True)
        print(before.stdout, file=__import__('sys').stderr)
        if before.returncode != 0:
            raise SystemExit(f'Q29 session exited: {before.stderr}')
        reports = []
        for columns, rows in [(40, 12), (64, 18), (80, 24), (120, 30), (240, 60)]:
            subprocess.run(['tmux', '-L', socket, 'resize-window', '-t', 'q29', '-x', str(columns), '-y', str(rows)], check=True)
            time.sleep(0.5)
            plain = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
            ansi = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-e', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
            lines = [line.rstrip() for line in strip_ansi(plain).splitlines() if line.strip()]
            assert any('Runs' in line for line in lines), (columns, rows, lines)
            assert any('Esc' in line for line in lines), (columns, rows, lines)
            assert all(wcswidth(line) <= columns for line in lines), (columns, rows, max(lines, key=wcswidth))
            reports.append({'columns': columns, 'rows': rows, 'plain': lines, 'ansi': ansi.splitlines()})
        subprocess.run(['tmux', '-L', socket, 'resize-window', '-t', 'q29', '-x', '120', '-y', '30'], check=True)
        time.sleep(0.5)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Enter'], check=True)
        time.sleep(1.2)
        transcript = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'Transcript' in transcript and '中文任务' in transcript, transcript
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Escape'], check=True)
        time.sleep(0.4)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'i'], check=True)
        time.sleep(0.8)
        overview = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'Overview' in overview and 'TASK' in overview, overview
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'd'], check=True)
        time.sleep(0.5)
        details = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'RUNTIME DETAILS' in details, details
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Escape'], check=True)
        time.sleep(0.3)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', '2'], check=True)
        time.sleep(0.5)
        agents = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'Agents' in agents and ('CONFIGURATION' in agents or 'Configured model' in agents), agents
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', '3'], check=True)
        time.sleep(0.5)
        history = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'History' in history and 'attempt-old' in history or 'reviewer' in history, history
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', '1'], check=True)
        time.sleep(0.4)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', '/'], check=True)
        time.sleep(0.2)
        subprocess.run(['tmux', '-L', socket, 'set-buffer', '-b', 'q29', '中文'], check=True)
        subprocess.run(['tmux', '-L', socket, 'paste-buffer', '-b', 'q29', '-t', 'q29'], check=True)
        time.sleep(0.3)
        filtered = subprocess.run(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'q29'], capture_output=True, text=True, check=True).stdout
        assert 'Filter: 中文' in filtered, filtered
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Enter'], check=True)
        time.sleep(0.3)
        subprocess.run(['tmux', '-L', socket, 'send-keys', '-t', 'q29', 'Escape'], check=True)
        record_evidence('q29-visual.json', {
            'host': version,
            'tmux': subprocess.run(['tmux', '-V'], capture_output=True, text=True, check=True).stdout.strip(),
            'bundle': str(bundle),
            'sizes': reports,
            'overview': overview.splitlines(),
            'details': details.splitlines(),
            'transcript': transcript.splitlines(),
            'agents': agents.splitlines(),
            'history': history.splitlines(),
            'filter': filtered.splitlines(),
        })
    finally:
        subprocess.run(['tmux', '-L', socket, 'kill-server'], capture_output=True)
print('Q29_VISUAL_PASS')
