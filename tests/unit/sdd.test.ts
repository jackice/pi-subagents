import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mapRunToCompleted, SddStore } from '../../src/integration/sdd.ts';
import { REVIEW_SCHEMA } from '../../src/definitions/review-schema.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'x', mode: 'background', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, endedAt: 2, structured: { verdict: 'pass' },
  usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 2,
};

test('maps run snapshots to legacy completed fields', () => {
  assert.deepEqual(mapRunToCompleted(run), { ok: true, stopped: false, detached: false, interrupted: false, structuredOutput: { verdict: 'pass' } });
  assert.equal(mapRunToCompleted({ ...run, state: 'cancelled' }).stopped, true);
  assert.equal(mapRunToCompleted({ ...run, state: 'interrupted' }).interrupted, true);
  assert.equal(mapRunToCompleted({ ...run, availability: 'unknown' }).detached, true);
});

test('records and reloads correlated SDD nodes idempotently', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-'));
  try {
    const store = new SddStore(root, 'delivery-1');
    assert.equal(store.identity('BASE').deliveryId, 'delivery-1');
    const hash = SddStore.schemaHash(REVIEW_SCHEMA);
    store.record({ role: 'reviewer', schemaSha256: hash, correlation: 'node-1', runId: 'r1', attemptId: 'a1', state: 'succeeded', structuredOutput: { verdict: 'pass', summary: 'ok', findings: [] }, verdict: 'pass' });
    const nodes = new SddStore(root, 'delivery-1').load();
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0]?.correlation, 'node-1');
    assert.equal(store.latest('node-1')?.verdict, 'pass');
    assert.throws(() => store.record({ role: 'reviewer', schemaSha256: 'bad', correlation: 'x', runId: 'r', attemptId: 'a', state: 'succeeded' }), /sha256/);
    assert.throws(() => SddStore.validateReviewOutput({ verdict: 'maybe', summary: 'x', findings: [] }), /verdict/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
