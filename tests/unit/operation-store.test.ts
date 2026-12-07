import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OperationError, OperationStore } from '../../src/storage/operation-store.ts';

const digest = (letter: string) => letter.repeat(64);
const member = (index: number) => ({ index, runId: `run-${index}`, attemptId: `attempt-${index}` });
const prepared = (store: OperationStore, overrides: Record<string, unknown> = {}) => store.prepare({
  ownerRef: 'session-1',
  operationId: 'op-1',
  requestDigest: digest('a'),
  planned: [member(0), member(1)],
  ...overrides,
});
const receipt = (overrides: Record<string, unknown> = {}) => ({
  ownerRef: 'session-1',
  operationId: 'op-1',
  requestDigest: digest('a'),
  admissionId: 'adm-1',
  members: [member(0), member(1)],
  ...overrides,
});

test('[H1-02] operation receipt is write-once and point-readable by owner and operation', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-'));
  try {
    const store = new OperationStore(dir);
    prepared(store);
    const intent = store.get('session-1', 'op-1');
    assert.equal(intent?.state, 'prepared');

    const committed = store.commit(receipt());
    assert.deepEqual(committed.members.map((entry) => entry.runId), ['run-0', 'run-1']);
    const found = store.get('session-1', 'op-1');
    assert.equal(found?.state, 'committed');
    assert.deepEqual(found?.state === 'committed' ? found.receipt.members : [], committed.members);

    const before = await readFile(store.receiptPath('session-1', 'op-1'), 'utf8');
    assert.deepEqual(store.commit(receipt()), committed);
    assert.equal(await readFile(store.receiptPath('session-1', 'op-1'), 'utf8'), before, 'replay must not rewrite the receipt');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-02] same operation with a different digest is a conflict', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-conflict-'));
  try {
    const store = new OperationStore(dir);
    prepared(store);
    assert.throws(() => prepared(store, { requestDigest: digest('b') }), (error: unknown) => error instanceof OperationError && error.code === 'OPERATION_CONFLICT');
    store.commit(receipt());
    assert.throws(() => store.commit(receipt({ requestDigest: digest('b') })), (error: unknown) => error instanceof OperationError && error.code === 'OPERATION_CONFLICT');
    assert.throws(() => store.commit(receipt({ operationId: 'op-2' })), (error: unknown) => error instanceof OperationError && error.code === 'OPERATION_NOT_PREPARED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-02] operation identity is scoped by owner', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-owner-'));
  try {
    const store = new OperationStore(dir);
    prepared(store);
    prepared(store, { ownerRef: 'session-2' });
    store.commit(receipt());
    store.commit(receipt({ ownerRef: 'session-2' }));
    assert.equal(store.get('session-1', 'op-1')?.state, 'committed');
    assert.equal(store.get('session-2', 'op-1')?.state, 'committed');
    assert.equal(store.get('session-3', 'op-1'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-02] reordered receipt members are rejected against the prepared intent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-reorder-'));
  try {
    const store = new OperationStore(dir);
    prepared(store);
    assert.throws(
      () => store.commit(receipt({ members: [{ index: 0, runId: 'run-1', attemptId: 'attempt-1' }, { index: 1, runId: 'run-0', attemptId: 'attempt-0' }] })),
      (error: unknown) => error instanceof OperationError && error.code === 'OPERATION_CONFLICT',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-02] corrupt receipts fail closed instead of looking absent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-corrupt-'));
  try {
    const store = new OperationStore(dir);
    const file = store.receiptPath('session-1', 'op-1');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{not json');
    assert.throws(() => store.get('session-1', 'op-1'), (error: unknown) => error instanceof OperationError && error.code === 'CORRUPT_OPERATION');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[H1-02] 10000-operation history is a direct point lookup', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'operation-bulk-'));
  try {
    const store = new OperationStore(dir);
    for (let index = 0; index < 10000; index += 1) {
      const file = store.receiptPath('bulk-owner', `op-${index}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({
        version: 1,
        ownerRef: 'bulk-owner',
        operationId: `op-${index}`,
        requestDigest: 'c'.repeat(64),
        admissionId: `adm-${index}`,
        members: [{ index: 0, runId: `run-${index}`, attemptId: `attempt-${index}` }],
        committedAt: 1,
      }));
    }
    const found = store.get('bulk-owner', 'op-9999');
    assert.equal(found?.state, 'committed');
    assert.equal(found?.state === 'committed' ? found.receipt.members[0]?.runId : undefined, 'run-9999');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
