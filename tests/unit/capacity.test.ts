import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { LOCK_WAIT_BUDGET_MS, RuntimeLockError, readRuntimeLock, runtimeLockPath, withRuntimeLock, withRuntimeLockAsync } from '../../src/runtime/lock.ts';

const ref = (runId: string, attemptId = 'attempt-1') => ({ runId, attemptId });

test('[T08] global capacity is shared across instances and rejects over-capacity', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-'));
  try {
    const first = new GlobalCapacity(root, 1);
    const second = new GlobalCapacity(root, 1);
    const held = first.reserve(ref('r1'));
    assert.ok(held);
    assert.equal(second.reserve(ref('r2')), undefined);
    assert.equal(first.release(held.ref, held.token), true);
    const next = second.reserve(ref('r2'));
    assert.ok(next);
    assert.equal(second.reserve(ref('r3')), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-02] slot fence verifies ref and token before start', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-fence-'));
  try {
    const capacity = new GlobalCapacity(root, 1);
    const held = capacity.reserve(ref('r1'));
    assert.ok(held);
    assert.equal(capacity.verify(held.ref, held.token), true);
    assert.equal(capacity.verify(ref('r2'), held.token), false);
    assert.equal(capacity.verify(held.ref, 'wrong-token'), false);
    capacity.markUnknown(held.ref, held.token, 'test');
    assert.equal(capacity.verify(held.ref, held.token), false, 'unknown slots must not start');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] release requires the owning token', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-token-'));
  try {
    const capacity = new GlobalCapacity(root, 2);
    const first = capacity.reserve(ref('r1'));
    assert.ok(first);
    assert.equal(capacity.release(first.ref, 'not-the-token'), false);
    assert.ok(capacity.get(first.ref), 'slot must survive a mismatched release');
    const second = capacity.reserve(ref('r2'));
    assert.ok(second);
    assert.equal(capacity.release(first.ref, 'not-the-token'), false);
    assert.equal(capacity.release(second.ref, second.token), true);
    assert.equal(capacity.get(first.ref)?.state, 'reserved');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] a dead reserved slot with no launch evidence is reclaimed; claimed/unknown are kept', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-reclaim-'));
  try {
    const capacity = new GlobalCapacity(root, 2);
    await mkdir(capacity.dir, { recursive: true });
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('dead-run'), token: 'dead-token', slot: 0, state: 'reserved',
      pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    const claimed = capacity.reserve(ref('live-run'));
    assert.ok(claimed);
    assert.equal(claimed.slot, 0, 'dead reserved slot must be reusable');
    assert.equal(capacity.claim(claimed.ref, claimed.token, { pid: 999999, start: 'gone' }), true);
    assert.equal(capacity.release(claimed.ref, claimed.token), true);

    await writeFile(path.join(capacity.dir, 'slot-1.json'), JSON.stringify({
      version: 1, ref: ref('claimed-dead'), token: 'claimed-token', slot: 1, state: 'claimed',
      pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    const second = capacity.reserve(ref('other-run'));
    assert.equal(second?.slot, 0, 'claimed dead slot must not be recycled');
    assert.equal(capacity.get(ref('claimed-dead'))?.state, 'claimed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] reserved slot with launch evidence is never reclaimed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-evidence-'));
  try {
    const capacity = new GlobalCapacity(root, 1);
    await mkdir(capacity.dir, { recursive: true });
    await mkdir(path.join(root, 'subagents', 'runs', 'with-intent', 'attempts', 'attempt-1', 'launch'), { recursive: true });
    await writeFile(path.join(root, 'subagents', 'runs', 'with-intent', 'attempts', 'attempt-1', 'launch', 'launch.json'), '{}', 'utf8');
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('with-intent'), token: 'pending', slot: 0, state: 'reserved',
      pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    assert.equal(capacity.reserve(ref('new-run')), undefined, 'launch evidence blocks reclaim');
    assert.equal(capacity.get(ref('with-intent'))?.token, 'pending');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T10] runtime lock excludes other holders and releases only its own token', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lock-'));
  try {
    let inner: unknown;
    withRuntimeLock(root, () => {
      try {
        withRuntimeLock(root, () => undefined);
      } catch (error) {
        inner = error;
      }
      const state = readRuntimeLock(root);
      assert.equal(state?.record?.pid, process.pid);
    });
    assert.equal(inner instanceof RuntimeLockError, true);
    assert.equal((inner as RuntimeLockError).code, 'LOCK_HELD');
    assert.equal(existsSync(runtimeLockPath(root)), false, 'lock must be removed on release');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T10] async lock wait gives up with RUNTIME_BUSY inside the budget', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lock-busy-'));
  try {
    withRuntimeLock(root, () => {
      // 同步持锁期间无法调用异步入口；用独立进程模拟持锁。
    });
    const child = spawn(process.execPath, ['-e', `
import { withRuntimeLock } from ${JSON.stringify(path.resolve('src/runtime/lock.ts'))};
withRuntimeLock(${JSON.stringify(root)}, () => {
  process.stdout.write('HELD\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
});
`], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout?.once('data', (chunk: Buffer) => (chunk.toString().includes('HELD') ? resolve() : reject(new Error(chunk.toString()))));
      child.once('error', reject);
    });
    const started = Date.now();
    let error: unknown;
    try {
      await withRuntimeLockAsync(root, () => undefined, { budgetMs: 300 });
    } catch (caught) {
      error = caught;
    }
    const elapsed = Date.now() - started;
    assert.equal(error instanceof RuntimeLockError, true);
    assert.equal((error as RuntimeLockError).code, 'RUNTIME_BUSY');
    assert.ok(elapsed >= 250 && elapsed < 2000, `budgeted wait should be bounded, took ${elapsed}ms`);
    child.kill('SIGKILL');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T10] lock record carries pid/start/token and never deletes a foreign lock', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lock-foreign-'));
  try {
    await mkdir(path.join(root, 'subagents', 'runtime'), { recursive: true });
    await writeFile(runtimeLockPath(root), JSON.stringify({ version: 1, pid: 1, start: 'init', token: 'foreign', createdAt: 1 }), 'utf8');
    assert.throws(() => withRuntimeLock(root, () => undefined), (error: unknown) => error instanceof RuntimeLockError && error.code === 'LOCK_HELD');
    assert.equal(readRuntimeLock(root)?.record?.token, 'foreign', 'foreign lock must be preserved');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] lock wait budget constant is the documented 2s', () => {
  assert.equal(LOCK_WAIT_BUDGET_MS, 2000);
});

test('[T64] acquiring and releasing the runtime lock leaves no temp files behind', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lock-temp-'));
  try {
    withRuntimeLock(root, () => undefined);
    await withRuntimeLockAsync(root, () => undefined, { budgetMs: 1000 });
    const dir = path.join(root, 'subagents', 'runtime');
    const leftovers = (await readdir(dir)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], `temporary lock files must be removed: ${leftovers.join(',')}`);
    assert.equal(existsSync(runtimeLockPath(root)), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] a corrupt slot file is treated as occupied and never overwritten', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-corrupt-'));
  try {
    const capacity = new GlobalCapacity(root, 2);
    await mkdir(capacity.dir, { recursive: true });
    await writeFile(path.join(capacity.dir, 'slot-0.json'), '{ not json', 'utf8');
    const first = capacity.reserve(ref('r1'));
    assert.equal(first?.slot, 1, 'the corrupt slot must not be reused');
    assert.deepEqual(capacity.diagnostics(), ['slot-0.json is unreadable or invalid; treated as occupied']);
    const full = new GlobalCapacity(root, 1);
    assert.equal(full.reserve(ref('r2')), undefined, 'a corrupt slot still consumes capacity');
    const reopened = new GlobalCapacity(await mkdtemp(path.join(tmpdir(), 'capacity-corrupt-single-')), 1);
    await mkdir(reopened.dir, { recursive: true });
    await writeFile(path.join(reopened.dir, 'slot-0.json'), 'null', 'utf8');
    assert.equal(reopened.reserve(ref('r3')), undefined);
    assert.equal((await readdir(reopened.dir)).includes('slot-0.json'), true, 'corrupt file must be preserved');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] a slot record whose internal id disagrees with its filename cannot hide another slot', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-mismatch-'));
  try {
    const capacity = new GlobalCapacity(root, 2);
    await mkdir(capacity.dir, { recursive: true });
    // slot-0 活跃；slot-1 损坏成"声称自己是 slot 0 且可回收"
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('live'), token: 'live-token', slot: 0, state: 'claimed',
      pid: process.pid, start: 'alive', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    await writeFile(path.join(capacity.dir, 'slot-1.json'), JSON.stringify({
      version: 1, ref: ref('dead'), token: 'dead-token', slot: 0, state: 'reserved',
      pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    assert.equal(capacity.reserve(ref('new-run')), undefined, 'both slots must count as occupied');
    assert.equal(capacity.get({ runId: 'live', attemptId: 'attempt-1' })?.state, 'claimed');
    assert.equal(capacity.diagnostics().some((line) => line.includes('slot-1.json')), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H6-03] alive PID with unknown start identity is never reclaimed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-unknown-start-'));
  try {
    const capacity = new GlobalCapacity(root, 1);
    await mkdir(capacity.dir, { recursive: true });
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('live-unknown'), token: 'token', slot: 0, state: 'reserved',
      pid: process.pid, start: null, createdAt: 1, updatedAt: 1,
    }), 'utf8');
    assert.equal(capacity.reserve(ref('contender')), undefined, 'alive unknown identity must stay occupied');
    assert.equal(capacity.get(ref('live-unknown'))?.token, 'token');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] dead unknown slot with a terminal run and no launch evidence is reclaimed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-unknown-'));
  try {
    const capacity = new GlobalCapacity(root, 1);
    await mkdir(capacity.dir, { recursive: true });
    const base = path.join(root, 'subagents', 'runs', 'dead-run', 'attempts', 'attempt-1');
    await mkdir(base, { recursive: true });
    await writeFile(path.join(base, 'run.json'), JSON.stringify({ state: 'failed' }), 'utf8');
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('dead-run'), token: 'dead-token', slot: 0, state: 'unknown',
      pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1, reason: 'cleanup unknown after failed',
    }), 'utf8');
    const next = capacity.reserve(ref('new-run'));
    assert.equal(next?.slot, 0);
    assert.equal(capacity.get(ref('dead-run')), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T08] live or non-terminal unknown slots are never reclaimed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-unknown-'));
  try {
    const capacity = new GlobalCapacity(root, 2);
    await mkdir(capacity.dir, { recursive: true });
    const liveBase = path.join(root, 'subagents', 'runs', 'live-run', 'attempts', 'attempt-1');
    await mkdir(liveBase, { recursive: true });
    await writeFile(path.join(liveBase, 'run.json'), JSON.stringify({ state: 'running' }), 'utf8');
    await writeFile(path.join(capacity.dir, 'slot-0.json'), JSON.stringify({
      version: 1, ref: ref('live-run'), token: 'live-token', slot: 0, state: 'unknown',
      pid: process.pid, start: null, createdAt: 1, updatedAt: 1,
    }), 'utf8');
    const first = capacity.reserve(ref('new-a'));
    assert.equal(first?.slot, 1, 'non-terminal unknown stays occupied');
    const second = capacity.reserve(ref('new-b'));
    assert.equal(second, undefined, 'capacity is exhausted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
