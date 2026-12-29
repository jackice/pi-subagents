import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import test from 'node:test';
import { trackDetachedChildren } from '../../src/runtime/child-process-tracking.ts';
import { isAlive, killProcessGroups, processStart } from '../../src/runtime/process-tree.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('[P1-03] tracks detached children, keeps spawn semantics, and restores the prototype', async () => {
  const original = (ChildProcess.prototype as unknown as { spawn?: unknown }).spawn;
  const tracker = trackDetachedChildren();
  const pids: number[] = [];
  try {
    assert.equal(tracker.installed, true);
    assert.notEqual((ChildProcess.prototype as unknown as { spawn?: unknown }).spawn, original);

    const detached = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { detached: true, stdio: 'ignore' });
    detached.unref();
    assert.equal(typeof detached.pid, 'number');
    pids.push(detached.pid as number);
    assert.equal(tracker.tracked.get(detached.pid as number), processStart(detached.pid as number));

    const plain = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'ignore' });
    plain.unref();
    pids.push(plain.pid as number);
    assert.equal(tracker.tracked.has(plain.pid as number), false);

    // 不存在的可执行文件仍按 Node 语义异步报错，而不是被补丁吞掉或同步抛出
    const missing = spawn('definitely-not-a-real-binary-p1-03', [], { detached: true, stdio: 'ignore' });
    const error = await new Promise<Error>((resolve) => missing.once('error', resolve));
    assert.equal((error as NodeJS.ErrnoException).code, 'ENOENT');
  } finally {
    tracker.restore();
    tracker.restore();
    assert.equal((ChildProcess.prototype as unknown as { spawn?: unknown }).spawn, original);
    await killProcessGroups(pids);
  }
});

test('[P1-03] tracked detached children are cleaned up by process group', async () => {
  const tracker = trackDetachedChildren();
  try {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid as number;
    await sleep(50);
    assert.equal(isAlive(pid), true);
    assert.equal(tracker.tracked.has(pid), true);
    const killed = await killProcessGroups(tracker.tracked.keys(), { expectedStarts: tracker.tracked, graceMs: 200 });
    assert.deepEqual(killed, [pid]);
    await sleep(50);
    assert.equal(isAlive(pid), false);
  } finally {
    tracker.restore();
  }
});

test('[P1-03] tracking can be restored and no longer records later spawns', async () => {
  const tracker = trackDetachedChildren();
  const pids: number[] = [];
  try {
    tracker.restore();
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    pids.push(child.pid as number);
    assert.equal(tracker.tracked.size, 0);
  } finally {
    tracker.restore();
    await killProcessGroups(pids);
  }
});
