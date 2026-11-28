import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LaunchError, LaunchStore } from '../../src/runtime/launch.ts';

test('launch intent without a claim is unknown, never relaunchable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'launch-'));
  const store = new LaunchStore(root);
  store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  assert.equal(store.classify(false, undefined), 'unknown');
  assert.throws(
    () => store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'other', manifestPath: '/m' }),
    (error: unknown) => error instanceof LaunchError && error.code === 'LAUNCH_EXISTS',
  );
  await rm(root, { recursive: true, force: true });
});

test('claim is single-writer; ready and dead classification are distinct', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'launch-'));
  const store = new LaunchStore(root);
  store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  const claim = store.claim({ pid: 123, start: 'start-1', nonce: 'n' });
  assert.equal(claim.pid, 123);
  assert.equal(store.classify(true, 'start-1'), 'claimed');
  assert.throws(
    () => store.claim({ pid: 456, start: 'start-2', nonce: 'n' }),
    (error: unknown) => error instanceof LaunchError && error.code === 'LAUNCH_CLAIMED',
  );
  store.markReady(123, 'start-1');
  assert.equal(store.classify(true, 'start-1'), 'ready');
  assert.equal(store.classify(false, 'start-1'), 'interrupted');
  assert.equal(store.classify(true, 'start-2'), 'unknown');
  await rm(root, { recursive: true, force: true });
});

test('launch root rejects symlink', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'launch-'));
  const link = path.join(root, 'link');
  await symlink(path.join(root, 'target'), link);
  assert.throws(
    () => new LaunchStore(link),
    (error: unknown) => error instanceof LaunchError && error.code === 'UNSAFE_PATH',
  );
  await rm(root, { recursive: true, force: true });
});

test('cleanup records explicit user confirmation and is idempotent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'launch-'));
  const store = new LaunchStore(root);
  store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  const cleanup = store.confirmCleanup({ confirmedBy: 'user', reason: 'verified dead' });
  assert.equal(cleanup.confirmedBy, 'user');
  assert.equal(store.readCleanup()?.reason, 'verified dead');
  assert.deepEqual(store.confirmCleanup({ confirmedBy: "other", reason: "again" }), cleanup);
  await rm(root, { recursive: true, force: true });
});
