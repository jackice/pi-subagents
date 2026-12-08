import base64
import html as html_lib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, '/Users/jackice/dev/src/github.com/jackice/pi-tool-ui/tests/pty')
from terminal import export_tui  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)

repo = Path(__file__).resolve().parents[2]
provider = repo / 'tests/pty/task-export-provider.ts'


def rendered_tools(html_path: Path) -> dict:
    html = html_path.read_text()
    match = re.search(r'<script id="session-data" type="application/json">([^<]+)</script>', html)
    assert match, '导出 HTML 缺少 session-data'
    data = json.loads(base64.b64decode(match.group(1)))
    tools = data.get('renderedTools')
    assert tools, '导出 HTML 未预渲染 Task'
    return tools


with tempfile.TemporaryDirectory(prefix='task-export-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    agent.mkdir()
    (agent / 'settings.json').write_text('{}')
    env = dict(PATH=os.environ['PATH'], HOME=str(root), TERM='xterm-256color',
               PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
    html_path = root / 'task.html'
    export_tui([pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session', str(root / 'session.jsonl'), '-ne',
                '-e', str(provider), '--model', 'task-export/local', '--tools', 'task', 'Run the task fixture'],
               env, root, b'TASK_EXPORT_DONE', str(html_path))
    tools = rendered_tools(html_path)
    assert len(tools) == 1, tools
    tool_id, value = next(iter(tools.items()))
    assert isinstance(value, dict), value
    expanded = html_lib.unescape(re.sub(r'<[^>]+>', '', value.get('resultHtmlExpanded') or ''))
    call = html_lib.unescape(re.sub(r'<[^>]+>', '', value.get('callHtml') or ''))
    assert 'Task' in call or 'Task' in expanded, (call, expanded)
    assert 'SpecReview' in expanded and 'succeeded' in expanded, expanded
    assert 'QualityReview' in expanded and 'failed' in expanded, expanded
    report = {
        'schemaVersion': 1,
        'host': version,
        'toolId': tool_id,
        'fields': sorted(value),
        'callHasTask': 'Task' in call,
        'expandedHasMembers': 'SpecReview' in expanded and 'QualityReview' in expanded,
        'expandedBytes': len(expanded),
    }
    out = repo / f'docs/evidence/ecosystem-layout/task-export-{version}.json'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
print('TASK_EXPORT_PASS')
