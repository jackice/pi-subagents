import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, '/Users/jackice/dev/src/github.com/jackice/pi-tool-ui/tests/pty')
from screen import render  # noqa: E402
from terminal import capture_tui  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)

repo = Path(__file__).resolve().parents[2]
provider = repo / 'tests/pty/task-export-provider.ts'
evidence = repo / 'docs/evidence/ecosystem-layout'

for pad in (0, 1):
    with tempfile.TemporaryDirectory(prefix=f'task-pad-{pad}-') as directory:
        root = Path(directory)
        agent = root / 'agent'
        agent.mkdir()
        (agent / 'settings.json').write_text(json.dumps({'outputPad': pad}))
        env = dict(PATH=os.environ['PATH'], HOME=str(root), TERM='xterm-256color',
                   PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
        screen = capture_tui(
            [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--no-session', '-ne',
             '-e', str(provider), '--model', 'task-export/local', '--tools', 'task', 'Run the task fixture'],
            env, root, b'TASK_EXPORT_DONE', b'TASK_EXPORT_DONE', rows=60, cols=100)
        lines = [line.replace(str(root), '<ROOT>') for line in render(screen, columns=100, lines=60)]
        card = next(line for line in lines if '╭─ Task' in line)
        leading = len(card) - len(card.lstrip(' '))
        assert leading == pad, (pad, leading, card)
        assert card.rstrip().endswith('╮'), card
        report = {'host': version, 'outputPad': pad, 'leading': leading, 'card': card}
        (evidence / f'task-pad-{version}-p{pad}.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
        print(json.dumps({'pad': pad, 'leading': leading}, ensure_ascii=False))
print('TASK_PAD_PASS')
