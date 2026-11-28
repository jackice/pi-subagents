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

test('renew extends expiry and expired leases are rejected', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-'));
  const store = new ControllerLeaseStore(root);
  const record = store.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' }, { ttlMs: 1000 });
  const firstExpiry = record.expiresAt;
  assert.ok(firstExpiry !== undefined);
  assert.throws(
    () => assertLease({ leaseId: 'lease-1', epoch: 1 }, record, firstExpiry + 1),
    (error: unknown) => error instanceof LeaseError && error.code === 'LEASE_EXPIRED',
  );
  const renewed = store.renew({ leaseId: 'lease-1', epoch: 1 }, 5000);
  assert.ok(renewed.expiresAt !== undefined && renewed.expiresAt > firstExpiry);
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 1 }, firstExpiry + 1), true);
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 1 }, renewed.expiresAt + 1), false);
  await rm(root, { recursive: true, force: true });
});

test('controller takeover with a higher epoch invalidates old credentials', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-'));
  const store = new ControllerLeaseStore(root);
  store.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  const takeover = store.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: 's', nonce: 'n' }, { takeover: true });
  assert.equal(takeover.epoch, 2);
  assert.equal(store.validate({ leaseId: 'lease-1', epoch: 1 }), false);
  assert.equal(store.validate({ leaseId: 'lease-2', epoch: 2 }), true);
  assert.throws(
    () => store.acquire({ leaseId: 'lease-3', epoch: 2, sessionId: 's', nonce: 'n' }, { takeover: true }),
    (error: unknown) => error instanceof LeaseError && error.code === 'STALE_EPOCH',
  );
  await rm(root, { recursive: true, force: true });
});
