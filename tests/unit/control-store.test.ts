import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ControlError, ControlStore } from '../../src/storage/control-store.ts';

const input = (overrides: Record<string, unknown> = {}) => ({
  ownerRef: 'session-1',
  commandId: 'cmd-1',
  kind: 'cancel' as const,
  target: { runId: 'run-1', attemptId: 'attempt-1' },
  payloadDigest: 'a'.repeat(64),
  ...overrides,
});

test('[H1-03] control command is write-once and replay does not reapply', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'control-'));
  try {
    const store = new ControlStore(dir);
    const first = store.begin(input());
    assert.equal(first.state, 'accepted');
    assert.deepEqual(store.begin(input()), first);
    assert.throws(() => store.begin(input({ payloadDigest: 'b'.repeat(64) })), (error: unknown) => error instanceof ControlError && error.code === 'CONTROL_CONFLICT');
    assert.throws(() => store.begin(input({ target: { runId: 'run-2', attemptId: 'attempt-2' } })), ControlError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-03] control settlement is terminal and survives replay', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'control-settle-'));
  try {
    const store = new ControlStore(dir);
    store.begin(input());
    const delivered = store.settle({ ownerRef: 'session-1', commandId: 'cmd-1', state: 'delivered' });
    assert.equal(delivered.state, 'delivered');
    assert.deepEqual(store.settle({ ownerRef: 'session-1', commandId: 'cmd-1', state: 'delivered' }), delivered);
    assert.throws(() => store.settle({ ownerRef: 'session-1', commandId: 'cmd-1', state: 'rejected' }), ControlError);
    assert.equal(store.get('session-1', 'cmd-1')?.state, 'delivered');
    assert.equal(store.get('session-2', 'cmd-1'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-03] corrupt control records fail closed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'control-corrupt-'));
  try {
    const store = new ControlStore(dir);
    const file = store.path('session-1', 'cmd-1');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{not json');
    assert.throws(() => store.get('session-1', 'cmd-1'), (error: unknown) => error instanceof ControlError && error.code === 'CORRUPT_CONTROL');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[U03] two control stores grant a dispatch claim only to the writer', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'control-claim-'));
  try {
    const first = new ControlStore(dir);
    const restarted = new ControlStore(dir);
    assert.equal(first.claim(input()).created, true);
    assert.equal(restarted.claim(input()).created, false);
    assert.throws(() => restarted.claim(input({ payloadDigest: 'b'.repeat(64) })), { code: 'CONTROL_CONFLICT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
