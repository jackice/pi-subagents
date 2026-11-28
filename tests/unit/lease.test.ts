import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertLease, ControllerLeaseStore, LeaseError } from '../../src/runtime/lease.ts';

test('controller lease validates exact lease and epoch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-'));
  const store = new ControllerLeaseStore(root);
  const record = store.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  assert.equal(record.epoch, 1);
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 1 }), true);
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 2 }), false);
  assert.deepEqual(assertLease({ leaseId: 'lease-1', epoch: 1 }, record), { leaseId: 'lease-1', epoch: 1 });
  assert.throws(
    () => assertLease({ leaseId: 'lease-1', epoch: 0 }, record),
    (error: unknown) => error instanceof LeaseError && error.code === 'STALE_EPOCH',
  );
  assert.throws(
    () => assertLease(undefined, record),
    (error: unknown) => error instanceof LeaseError && error.code === 'LEASE_REQUIRED',
  );
  await rm(root, { recursive: true, force: true });
});

test('higher epoch requires takeover; release allows a new controller', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-'));
  const store = new ControllerLeaseStore(root);
  store.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  assert.throws(
    () => store.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: 's', nonce: 'n' }),
    (error: unknown) => error instanceof LeaseError && error.code === 'LEASE_HELD',
  );
  store.release('lease-1');
  const next = store.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: 's', nonce: 'n' });
  assert.equal(next.leaseId, 'lease-2');
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 1 }), false);
  assert.equal(store.validate({ leaseId: 'lease-2', epoch: 2 }), true);
  await rm(root, { recursive: true, force: true });
});

test('lease root rejects a symlink', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-'));
  const link = path.join(root, 'link');
  await symlink(path.join(root, 'target'), link);
  assert.throws(
    () => new ControllerLeaseStore(link),
    (error: unknown) => error instanceof LeaseError && error.code === 'UNSAFE_PATH',
  );
  await rm(root, { recursive: true, force: true });
});
