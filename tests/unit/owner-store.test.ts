import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OwnerError, OwnerStore } from '../../src/storage/owner-store.ts';

const open = (store: OwnerStore, overrides: Record<string, unknown> = {}) => store.open({
  ownerRef: 'session-1',
  operationId: 'op-open',
  nonce: 'nonce-1',
  ...overrides,
});

test('[H1-03] owner open is durable and lost ACK can recover a valid token', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    assert.equal(first.created, true);
    assert.equal(first.record.generation, 1);
    assert.equal(first.record.state, 'active');
    assert.ok(first.token);

    const replay = open(store);
    assert.equal(replay.created, false);
    assert.ok(replay.token);
    assert.notEqual(replay.token, first.token);
    assert.equal(store.authenticate('session-1', replay.token as string), true);
    assert.equal(store.authenticate('session-1', first.token as string), false, 'recovered token replaces the lost one');

    const other = open(store, { nonce: 'nonce-2' });
    assert.equal(other.token, undefined, 'a different nonce must not receive a token');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-03] release and acquire advance generation; old token cannot control', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-acquire-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    assert.equal(store.release({ ownerRef: 'session-1', token: first.token as string }), true);
    assert.equal(store.authenticate('session-1', first.token as string), false);

    const acquired = store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire', nonce: 'nonce-2' });
    assert.equal(acquired.record.generation, 2);
    assert.equal(acquired.record.state, 'active');
    assert.equal(store.authenticate('session-1', acquired.token as string), true);
    assert.throws(() => store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire-2', nonce: 'nonce-3' }), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_ACTIVE');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H7-06] owner release is idempotent for the same token', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-release-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    assert.equal(store.release({ ownerRef: 'session-1', token: first.token as string }), true);
    assert.equal(store.release({ ownerRef: 'session-1', token: first.token as string }), true);
    assert.throws(() => store.release({ ownerRef: 'session-1', token: 'wrong-token' }), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_TOKEN');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-03] close requires released state and keeps owner terminal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-close-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    assert.throws(() => store.close({ ownerRef: 'session-1', token: first.token as string }), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_ACTIVE');
    store.release({ ownerRef: 'session-1', token: first.token as string });
    const closed = store.close({ ownerRef: 'session-1', token: first.token as string });
    assert.equal(closed.state, 'closed');
    assert.throws(() => store.acquire({ ownerRef: 'session-1', operationId: 'op-3', nonce: 'n3' }), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_CLOSED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('offlineClose closes an active owner without a token and is idempotent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-offline-'));
  try {
    const store = new OwnerStore(dir);
    store.open({ ownerRef: 'offline-owner', operationId: 'op-1', nonce: 'n-1' });
    assert.equal(store.offlineClose('offline-owner').state, 'closed');
    assert.equal(store.offlineClose('offline-owner').state, 'closed');
    assert.throws(() => store.open({ ownerRef: 'offline-owner', operationId: 'op-2', nonce: 'n-2' }), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_CLOSED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-04] released owner cannot be revived by replaying the original open', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-replay-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    store.release({ ownerRef: 'session-1', token: first.token as string });
    assert.throws(() => open(store), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_RELEASED');
    assert.equal(store.read('session-1')?.state, 'released');
    assert.equal(store.authenticate('session-1', first.token as string), false);
    const acquired = store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire', nonce: 'nonce-9' });
    assert.equal(acquired.record.generation, 2);
    // 旧 open 重放不得轮换/覆盖新控制者
    const replay = open(store);
    assert.equal(replay.token, undefined);
    assert.equal(replay.record.generation, 2);
    assert.equal(store.authenticate('session-1', acquired.token as string), true);
    assert.equal(store.read('session-1')?.nonce, 'nonce-9');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-04] closed owner cannot be reopened', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-closed-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    store.release({ ownerRef: 'session-1', token: first.token as string });
    store.close({ ownerRef: 'session-1', token: first.token as string });
    assert.throws(() => open(store), (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_CLOSED');
    assert.equal(store.read('session-1')?.state, 'closed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[RR-04b] owner.acquire lost-ACK replay recovers the current generation token; released replay cannot reacquire', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-acquire-lost-'));
  try {
    const store = new OwnerStore(dir);
    const first = open(store);
    store.release({ ownerRef: 'session-1', token: first.token as string });
    const acquired = store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire', nonce: 'nonce-2' });
    assert.equal(acquired.record.generation, 2);
    const replay = store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire', nonce: 'nonce-2' });
    assert.equal(replay.record.generation, 2, 'lost-ACK replay must not advance generation');
    assert.equal(replay.record.state, 'active');
    assert.ok(replay.token);
    assert.notEqual(replay.token, acquired.token);
    assert.equal(store.authenticate('session-1', replay.token as string), true);
    assert.equal(store.authenticate('session-1', acquired.token as string), false);
    assert.throws(
      () => store.acquire({ ownerRef: 'session-1', operationId: 'other-op', nonce: 'nonce-3' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_ACTIVE',
    );
    store.release({ ownerRef: 'session-1', token: replay.token as string });
    assert.throws(
      () => store.acquire({ ownerRef: 'session-1', operationId: 'op-acquire', nonce: 'nonce-2' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_RELEASED',
      'historical acquire replay after release must not create a new generation',
    );
    const next = store.acquire({ ownerRef: 'session-1', operationId: 'op-next', nonce: 'nonce-4' });
    assert.equal(next.record.generation, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R04/R10] historical acquire operations cannot revive across generations or after reopen', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-history-'));
  try {
    const store = new OwnerStore(dir);
    const opened = open(store);
    store.release({ ownerRef: 'session-1', token: opened.token as string });
    const second = store.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'nonce-2' });
    assert.equal(second.record.generation, 2);
    store.release({ ownerRef: 'session-1', token: second.token as string });
    const third = store.acquire({ ownerRef: 'session-1', operationId: 'op-3', nonce: 'nonce-3' });
    assert.equal(third.record.generation, 3);
    store.release({ ownerRef: 'session-1', token: third.token as string });
    assert.throws(
      () => store.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'nonce-2' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_RELEASED',
    );
    assert.throws(
      () => store.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'different-nonce' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_OPERATION_CONFLICT',
    );
    assert.equal(store.read('session-1')?.generation, 3);
    assert.equal(store.read('session-1')?.state, 'released');
    const restarted = new OwnerStore(dir);
    assert.throws(
      () => restarted.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'nonce-2' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_RELEASED',
    );
    const next = restarted.acquire({ ownerRef: 'session-1', operationId: 'op-4', nonce: 'nonce-4' });
    assert.equal(next.record.generation, 4);
    assert.equal(restarted.authenticate('session-1', next.token as string), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S06] legacy owner records without operation history fail closed until a new owner is initialized', async () => {
  const { readdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-legacy-'));
  try {
    const store = new OwnerStore(dir);
    const opened = open(store);
    store.release({ ownerRef: 'session-1', token: opened.token as string });
    const second = store.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'nonce-2' });
    store.release({ ownerRef: 'session-1', token: second.token as string });
    const third = store.acquire({ ownerRef: 'session-1', operationId: 'op-3', nonce: 'nonce-3' });
    store.release({ ownerRef: 'session-1', token: third.token as string });
    const root = path.join(dir, 'subagents', 'runtime-v2', 'owners');
    const file = path.join(root, readdirSync(root)[0] as string);
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete raw.operations;
    writeFileSync(file, JSON.stringify(raw));
    const upgraded = new OwnerStore(dir);
    assert.throws(
      () => upgraded.acquire({ ownerRef: 'session-1', operationId: 'op-2', nonce: 'nonce-2' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_MIGRATION_REQUIRED',
    );
    assert.throws(
      () => upgraded.acquire({ ownerRef: 'session-1', operationId: 'op-4', nonce: 'nonce-4' }),
      (error: unknown) => error instanceof OwnerError && error.code === 'OWNER_MIGRATION_REQUIRED',
    );
    assert.equal(upgraded.read('session-1')?.generation, 3, 'legacy record remains readable');
    const fresh = upgraded.open({ ownerRef: 'session-2', operationId: 'op-new', nonce: 'n1' });
    assert.equal(fresh.created, true);
    assert.equal(upgraded.authenticate('session-2', fresh.token as string), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
