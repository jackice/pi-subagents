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
bundle = Path(os.environ.get('H5_BUNDLE') or repo / 'bundle/index.js')
probe = repo / 'tests/pty/h5-busy-probe.ts'

with tempfile.TemporaryDirectory(prefix='h5-busy-') as directory:
    root = Path(directory)
    agent = root / 'agent'
    home = root / 'home'
    log = root / 'h5.jsonl'
    home.mkdir()
    (agent / 'agents').mkdir(parents=True)
    child_provider = repo / 'tests/pty/h5-child-provider.ts'
    (agent / 'agents/h5-worker.md').write_text('---\nname: h5-worker\ndescription: H5 worker\ntools: read\nextensions: h5-child-provider\n---\nWork slowly.\n')
    (root / 'h5-child-fixture.txt').write_text('H5_CHILD_FIXTURE\n')
    (root / 'h5-child-fixture-2.txt').write_text('H5_CHILD_FIXTURE_2\n')
    (agent / 'settings.json').write_text(json.dumps({'theme': 'dark', 'subagents': {'allowedExtensions': {'h5-child-provider': {'entry': str(child_provider)}}}}))
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent),
               PI_TELEMETRY='0', H5_LOG=str(log), H5_SESSIONS=str(agent / 'subagents/sessions'),
               H5_CHILD_READ=str(root), H5_CHILD_LOG=str(log), H5_RUNS=str(agent / 'subagents/runs'))
    command = [pi, '--offline', '--no-approve', '--no-mcp', '-nc', '--session-id', 'h5-busy-session',
               '-ne', '-e', str(bundle), '-e', str(probe), '--model', 'h5/local', '--tools', 'task']
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
    process = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave, cwd=root, env=env)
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

    def wait(marker, timeout=20):
        deadline = time.monotonic() + timeout
        while marker not in output and time.monotonic() < deadline:
            read(0.2)
        assert marker in output, output[-6000:].decode(errors='replace')

    def wait_log(predicate, timeout=20):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if log.is_file():
                entries = [json.loads(line) for line in log.read_text().splitlines() if line.strip()]
                if any(predicate(entry) for entry in entries):
                    return entries
            read(0.2)
        assert False, output[-6000:].decode(errors='replace')

    def screen():
        return render(bytes(output), columns=120, lines=30)

    try:
        read(2.0)
        os.write(master, b'Run H5\r')
        wait_log(lambda entry: entry['event'] == 'tool_start' and entry.get('tool') == 'task')
        # Task is executing and has not returned; keep an unsent draft.
        os.write(master, b'DRAFT_KEEP')
        wait(b'DRAFT_KEEP')
        os.write(master, b'\x1bg')  # alt+g
        wait(b'H5_BUSY_OVERLAY')
        os.write(master, b't')
        wait(b'H5_TRANSCRIPT_PROBE')
        os.write(master, b'r')
        deadline = time.monotonic() + 20
        while b'HAS_READ=true' not in output and time.monotonic() < deadline:
            read(0.3)
            os.write(master, b'r')
        assert b'HAS_READ=true' in output, output[-6000:].decode(errors='replace')
        assert b'BOUND=yes' in output, output[-6000:].decode(errors='replace')
        assert b'OBSERVATION=yes' in output, output[-6000:].decode(errors='replace')
        transcript = screen()
        os.write(master, b'\x1b')
        read(0.4)
        os.write(master, b'\x1b')
        read(0.6)
        # Draft must survive; execution must still be running or finish exactly once afterwards.
        entries = wait_log(lambda entry: entry['event'] == 'tool_end' and entry.get('tool') == 'task', timeout=40)
        wait(b'H5_PARENT_DONE', timeout=30)
        wait_log(lambda entry: entry['event'] == 'agent_end', timeout=15)
        read(1.0)

    finally:
        if process.poll() is None:
            process.send_signal(signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        os.close(master)

    entries = [json.loads(line) for line in log.read_text().splitlines() if line.strip()]
    opens = [entry for entry in entries if entry['event'] == 'shortcut_open']
    closes = [entry for entry in entries if entry['event'] == 'shortcut_close']
    task_ends = [entry for entry in entries if entry['event'] == 'tool_end' and entry.get('tool') == 'task']
    agent_ends = [entry for entry in entries if entry['event'] == 'agent_end']
    assert len(opens) == 1, entries
    assert len(closes) == 1, entries
    assert len(task_ends) == 1, entries
    assert task_ends[0]['at'] >= closes[0]['at'], entries
    assert len(agent_ends) == 1, entries
    assert task_ends[0]['at'] >= opens[0]['at'], entries
    assert 'DRAFT_KEEP' in bytes(output).decode(errors='replace')
    record_evidence(f'h5-busy-{version}.json', {
        'host': version,
        'bundle': str(bundle),
        'probe': str(probe),
        'openedAt': opens[0]['at'],
        'closedAt': closes[0]['at'],
        'taskEndedAt': task_ends[0]['at'],
        'agentEnds': len(agent_ends),
        'draftPreserved': True,
        'transcriptVisible': [line for line in transcript if line.strip()],
        'log': entries,
    })
print('H5_BUSY_PASS')
