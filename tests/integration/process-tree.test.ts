import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import { descendantPids, isAlive, killDescendants } from '../../src/runtime/process-tree.ts';

function children(pid: number): number[] {
  try {
    const text = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim();
    return text.length === 0 ? [] : text.split('\n').map(Number);
  } catch {
    return [];
  }
}

test('kills uncooperative descendants with TERM then KILL', async () => {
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
