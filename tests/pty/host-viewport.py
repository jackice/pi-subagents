import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from pty_support import record_evidence, use_pty_helpers

use_pty_helpers('screen', 'terminal')
from screen import render  # noqa: E402
from terminal import capture_tui  # noqa: E402

pi = os.environ.get('PI_BIN') or 'pi'
version = subprocess.run([pi, '--version'], capture_output=True, text=True, check=True).stdout.strip()
expected = os.environ.get('PI_EXPECT_VERSION')
assert expected is None or version == expected, (version, expected)
provider = Path(__file__).resolve().with_name('host-viewport-provider.mjs')

for columns, rows, theme in ((40, 12, 'dark'), (120, 30, 'light')):
    with tempfile.TemporaryDirectory(prefix='h0-viewport-') as directory:
        root = Path(directory)
        agent = root / 'agent'
        agent.mkdir()
        (agent / 'settings.json').write_text(json.dumps({'theme': theme}))
        env = dict(PATH=os.environ['PATH'], HOME=str(root), TERM='xterm-256color',
                   PI_CODING_AGENT_DIR=str(agent), PI_TELEMETRY='0')
        allowed = rows * 9 // 10
        output = capture_tui(
            [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--no-session', '-ne', '-e', str(provider)],
            env, root, b'H0_WIDGET_2', b'H0_WIDGET_2', key=b'/h0-overlay\r',
            after=f'H0_ROW_{allowed - 1:02}'.encode(), rows=rows, cols=columns)
        screen = render(output, columns=columns, lines=rows)
        visible = [tuple(map(int, match.groups())) for line in screen
                   if (match := re.search(r'H0_ROW_(\d+) W=(\d+) R=(\d+)', line))]
        expected_rows = [(i, columns // 2, rows) for i in range(allowed)]
        assert visible == expected_rows, (columns, rows, theme, visible, screen)
        record_evidence(f'host-viewport-{version}-{columns}x{rows}.json', {
            'host': version, 'columns': columns, 'rows': rows, 'theme': theme,
            'widgetUpdated': True, 'overlayWidth': columns // 2, 'visibleOverlayRows': len(visible),
            'screen': screen,
        })
print('HOST_VIEWPORT_PASS')
