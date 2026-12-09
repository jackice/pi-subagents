from itertools import product
import json
import os
from pathlib import Path
import subprocess
import tempfile

from pty_support import record_evidence, use_pty_helpers
from wcwidth import wcswidth

use_pty_helpers('screen', 'terminal')
from screen import render  # noqa: E402
from terminal import capture_tui  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)

repo = Path(__file__).resolve().parents[2]
provider = repo / 'tests/pty/task-export-provider.ts'

for columns, pad in product((40, 100), (0, 1, 2, 4)):
    with tempfile.TemporaryDirectory(prefix=f'task-pad-{columns}-{pad}-') as directory:
        root = Path(directory)
        agent = root / 'agent'
        agent.mkdir()
        (agent / 'settings.json').write_text(json.dumps({'outputPad': pad}))
        env = dict(PATH=os.environ['PATH'], HOME=str(root), TERM='xterm-256color',
                   PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
        screen = capture_tui(
            [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--no-session', '-ne',
             '-e', str(provider), '--model', 'task-export/local', '--tools', 'task', 'Run the task fixture'],
            env, root, b'TASK_EXPORT_DONE', b'TASK_EXPORT_DONE', rows=60, cols=columns)
        lines = render(screen, columns=columns, lines=60)
        cards = [line for line in lines if '╭─ Task' in line]
        assert len(cards) == 1, (columns, pad, cards)
        card = cards[0]
        leading = len(card) - len(card.lstrip(' '))
        trailing = columns - wcswidth(card)
        # Pi 的用户设置只接受 0/1；2/4 由宿主组件探针直接传入渲染上下文。
        effective_pad = 0 if pad == 0 else 1
        assert (leading, trailing) == (effective_pad, effective_pad), (columns, pad, leading, trailing, card)
        assert card.endswith('╮'), card
        report = {'host': version, 'columns': columns, 'configuredPad': pad, 'outputPad': effective_pad,
                  'leading': leading, 'trailing': trailing, 'card': card}
        record_evidence(f'task-pad-{version}-w{columns}-p{pad}.json', report)
print('TASK_PAD_PASS')
