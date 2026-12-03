import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SddError, SddStore } from '../../src/integration/sdd.ts';

const git = { root: '/repo', commonDir: '/repo/.git', worktree: '/wt/one', baseHead: 'abc123' };
const sha = 'a'.repeat(64);

async function store(): Promise<{ root: string; store: SddStore }> {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-bindings-'));
  return { root, store: new SddStore(root, 'delivery-1') };
}

test('[T57] init is idempotent and rejects a different owner/base/worktree', async () => {
  const env = await store();
  try {
    const first = env.store.init({ base: '/wt/one', owner: { sessionId: 's1', branchId: 'b1' }, git });
    assert.equal(first.created, true);
    assert.deepEqual(first.identity.git, git);
    const again = env.store.init({ base: '/wt/one', owner: { sessionId: 's1', branchId: 'b1' }, git });
    assert.equal(again.created, false);
    const rejects = (fn: () => unknown) => assert.throws(fn, (error: unknown) => error instanceof SddError && error.code === 'DELIVERY_CONFLICT');
    rejects(() => env.store.init({ base: '/wt/one', owner: { sessionId: 'other' }, git }));
    rejects(() => env.store.init({ base: '/wt/two', owner: { sessionId: 's1', branchId: 'b1' }, git }));
    rejects(() => env.store.init({ base: '/wt/one', owner: { sessionId: 's1', branchId: 'b1' }, git: { ...git, baseHead: 'def456' } }));
    const fresh = new SddStore(env.root, 'delivery-2');
    assert.equal(fresh.init({ base: '/wt/one', owner: { sessionId: 's1' }, git }).created, true);
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
});

test('[T57] status is read-only and does not create a delivery identity', async () => {
  const env = await store();
  try {
    assert.equal(env.store.readIdentity(), undefined);
    assert.deepEqual(env.store.readBindings(), {});
    assert.deepEqual(env.store.readDispatches(), {});
    assert.equal(existsSync(path.join(env.store.root, 'identity.json')), false);
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
});

test('[T57] node binding is fixed once and dispatch happens at most once', async () => {
  const env = await store();
  try {
    const bound = env.store.bind({ nodeId: 'quality-r1', role: 'quality-reviewer', agentId: 'quality-reviewer', schemaSha256: sha, round: 'r1' });
    assert.equal(bound.created, true);
    assert.equal(env.store.bind({ nodeId: 'quality-r1', role: 'quality-reviewer', agentId: 'quality-reviewer', schemaSha256: sha, round: 'r1' }).created, false);
    assert.throws(
      () => env.store.bind({ nodeId: 'quality-r1', role: 'spec-reviewer', agentId: 'spec-reviewer', schemaSha256: sha, round: 'r1' }),
      (error: unknown) => error instanceof SddError && error.code === 'NODE_ALREADY_BOUND',
    );
    assert.throws(() => env.store.bind({ nodeId: '../escape', role: 'r', agentId: 'a', schemaSha256: sha, round: 'r1' }), /invalid node id/);
    env.store.markDispatched({ nodeId: 'quality-r1', runId: 'run-1', attemptId: 'attempt-1' });
    assert.throws(
      () => env.store.markDispatched({ nodeId: 'quality-r1', runId: 'run-2', attemptId: 'attempt-2' }),
      (error: unknown) => error instanceof SddError && error.code === 'SDD_NODE_ALREADY_DISPATCHED',
    );
    assert.throws(() => env.store.markDispatched({ nodeId: 'unbound', runId: 'r', attemptId: 'a' }), /not bound/);
    const reopened = new SddStore(env.root, 'delivery-1');
    assert.equal(reopened.readDispatches()['quality-r1']?.attemptId, 'attempt-1');
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
});

test('[T57] reuse links an existing node to one exact source attempt', async () => {
  const env = await store();
  try {
    env.store.bind({ nodeId: 'quality-r1', role: 'quality-reviewer', agentId: 'quality-reviewer', schemaSha256: sha, round: 'r1' });
    const link = env.store.linkReuse({ nodeId: 'quality-r1', sourceRunId: 'run-1', sourceAttemptId: 'attempt-1', reuseKey: 'k1' });
    assert.equal(link.reuseKey, 'k1');
    assert.equal(env.store.linkReuse({ nodeId: 'quality-r1', sourceRunId: 'run-1', sourceAttemptId: 'attempt-1', reuseKey: 'k1' }).linkedAt, link.linkedAt);
    assert.throws(
      () => env.store.linkReuse({ nodeId: 'quality-r1', sourceRunId: 'run-2', sourceAttemptId: 'attempt-2', reuseKey: 'k2' }),
      (error: unknown) => error instanceof SddError && error.code === 'REUSE_CONFLICT',
    );
    assert.throws(() => env.store.linkReuse({ nodeId: 'unbound', sourceRunId: 'r', sourceAttemptId: 'a', reuseKey: 'k' }), /not bound/);
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
});

test('[T57] node claims are write-once and only the same caller may retry', async () => {
  const env = await store();
  try {
    env.store.bind({ nodeId: 'q1', role: 'quality-reviewer', agentId: 'quality-reviewer', schemaSha256: sha, round: 'r1' });
    assert.equal(env.store.claimNode('q1', 'call-1'), 'claimed');
    assert.equal(env.store.claimNode('q1', 'call-1'), 'same-claim', 'the same tool call may retry');
    assert.throws(
      () => env.store.claimNode('q1', 'call-2'),
      (error: unknown) => error instanceof SddError && error.code === 'SDD_NODE_ALREADY_DISPATCHED',
    );
    assert.equal(env.store.releaseClaim('q1', 'call-2'), false, 'a foreign token must not release the claim');
    assert.equal(env.store.releaseClaim('q1', 'call-1'), true);
    assert.equal(env.store.claimNode('q1', 'call-3'), 'claimed');
    assert.throws(() => env.store.claimNode('unbound', 'call-1'), /not bound/);
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
});
