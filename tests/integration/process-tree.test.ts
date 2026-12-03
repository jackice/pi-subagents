import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import { descendantPids, isAlive, killDescendants, killProcessGroups, processGroupOf } from '../../src/runtime/process-tree.ts';

function children(pid: number): number[] {
  try {
    const text = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim();
    return text.length === 0 ? [] : text.split('\n').map(Number);
  } catch {
    return [];
  }
}

test('[T11] kills uncooperative descendants with TERM then KILL', async () => {
  const parent = spawn('sh', ['-c', 'trap "" TERM; sleep 30 & sleep 30 & wait'], { stdio: 'ignore' });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const pids = descendantPids(parent.pid as number);
    assert.ok(pids.length >= 2, `expected descendants, got ${pids.join(',')}`);
    const killed = await killDescendants(parent.pid as number, { graceMs: 200, pollMs: 20 });
    assert.deepEqual(killed.sort(), pids.sort());
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const pid of pids) assert.equal(isAlive(pid), false, `pid ${pid} survived`);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
  }
});

test('[T11] kills an orphaned process group after its leader exits', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = await mkdtemp(path.join(tmpdir(), 'orphan-group-'));
  const pidFile = path.join(dir, 'orphan.pid');
  const parent = spawn('sh', ['-c', `nohup sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}`], { detached: true, stdio: 'ignore' });
  try {
    const group = processGroupOf(parent.pid as number);
    assert.ok(group !== undefined);
    await new Promise((resolve) => parent.once('exit', resolve));
    const orphan = Number(await readFile(pidFile, 'utf8'));
    assert.equal(isAlive(orphan), true, 'orphan should outlive its shell');
    const killed = await killProcessGroups([group], { graceMs: 200, pollMs: 20 });
    assert.deepEqual(killed, [group]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(isAlive(orphan), false);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});
