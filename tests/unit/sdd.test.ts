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

test('trusted coordinator binds role schema and records the node', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-coord-'));
  try {
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const { parseAgentMarkdown } = await import('../../src/definitions/agents.ts');
    const { SddCoordinator } = await import('../../src/integration/sdd.ts');
    const agent = parseAgentMarkdown('---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', '<test>');
    const service = new SubagentService({
      backend: {
        async start() {
          return {
            steer: async () => undefined,
            abort: async () => undefined,
            result: Promise.resolve({ structured: { verdict: 'pass', summary: 'ok', findings: [] }, output: 'ok' }),
          };
        },
      },
    });
    const store = new SddStore(root, 'delivery-2');
    const coordinator = new SddCoordinator({
      store,
      service,
      schemas: { reviewer: REVIEW_SCHEMA },
      allowedRoles: ['reviewer'],
      reviewRoles: ['reviewer'],
      findAgent: (id) => id === 'reviewer' ? agent : undefined,
    });
    const { node } = await coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'review', mode: 'foreground', cwd: '/tmp', correlation: 'node-2' });
    assert.equal(node.verdict, 'pass');
    assert.equal(store.latest('node-2')?.schemaSha256, SddStore.schemaHash(REVIEW_SCHEMA));
    await assert.rejects(() => coordinator.execute({ role: 'worker', agentId: 'reviewer', task: 'x', mode: 'foreground', cwd: '/tmp', correlation: 'node-3' }), /not allowed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('F36 async implementation, parallel review, repair, invalid output, cancel, recovery', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-f36-'));
  try {
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const { parseAgentMarkdown } = await import('../../src/definitions/agents.ts');
    const { SddCoordinator } = await import('../../src/integration/sdd.ts');
    const agent = (id: string) => parseAgentMarkdown(`---\nname: ${id}\ndescription: ${id}\ntools: read\n---\n${id}.\n`, '<f36>');
    const worker = agent('worker');
    const reviewer = agent('reviewer');
    const spec = agent('spec-reviewer');
    const quality = agent('quality-reviewer');
    const workerSchema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
    const review = (verdict: string, summary: string) => ({ verdict, summary, findings: [] });
    const backend = {
      async start(input: { task: string }) {
        const { promise, resolve } = Promise.withResolvers<{ output?: string; structured?: unknown; error?: string }>();
        if (!input.task.includes('hang')) {
          const structured = input.task.includes('invalid') ? { verdict: 'maybe', summary: 'x', findings: [] }
            : input.task.includes('review-fail') ? review('fail', 'first pass failed')
            : input.task.includes('review-pass') ? review('pass', 'ok')
            : { ok: true };
          setImmediate(() => resolve({ output: 'done', structured }));
        }
        return { steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }), result: promise };
      },
    };
    const service = new SubagentService({ backend });
    const store = new SddStore(root, 'delivery-f36');
    const coordinator = new SddCoordinator({
      store, service,
      schemas: { worker: workerSchema, reviewer: REVIEW_SCHEMA, 'spec-reviewer': REVIEW_SCHEMA, 'quality-reviewer': REVIEW_SCHEMA },
      allowedRoles: ['worker', 'reviewer', 'spec-reviewer', 'quality-reviewer'],
      reviewRoles: ['reviewer', 'spec-reviewer', 'quality-reviewer'],
      findAgent: (id) => ({ worker, reviewer, 'spec-reviewer': spec, 'quality-reviewer': quality } as Record<string, typeof worker>)[id],
    });
    const implementation = await coordinator.execute({ role: 'worker', agentId: 'worker', task: 'implement', mode: 'background', cwd: '/tmp', correlation: 'impl' });
    assert.equal(mapRunToCompleted(implementation.run).ok, true);
    const [specNode, qualityNode] = await Promise.all([
      coordinator.execute({ role: 'spec-reviewer', agentId: 'spec-reviewer', task: 'review-pass', mode: 'background', cwd: '/tmp', correlation: 'spec' }),
      coordinator.execute({ role: 'quality-reviewer', agentId: 'quality-reviewer', task: 'review-pass', mode: 'background', cwd: '/tmp', correlation: 'quality' }),
    ]);
    assert.equal(specNode.node.verdict, 'pass');
    assert.equal(qualityNode.node.verdict, 'pass');
    const failed = await coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'review-fail', mode: 'background', cwd: '/tmp', correlation: 'review' });
    assert.equal(failed.node.verdict, 'fail');
    const repaired = await coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'review-pass', mode: 'background', cwd: '/tmp', correlation: 'review-repair' });
    assert.equal(repaired.node.verdict, 'pass');
    const before = store.load().length;
    await assert.rejects(() => coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'invalid', mode: 'background', cwd: '/tmp', correlation: 'invalid' }), /verdict/);
    assert.equal(store.load().length, before);
    const hanging = service.create({ agent: worker, task: 'hang', mode: 'background', cwd: '/tmp' });
    await new Promise((resolve) => setImmediate(resolve));
    const cancelled = await service.cancel(hanging.runId);
    assert.equal(mapRunToCompleted(cancelled).stopped, true);
    assert.equal(new SddStore(root, 'delivery-f36').load().length, before);
    assert.equal(new SddStore(root, 'delivery-f36').latest('review-repair')?.verdict, 'pass');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T57] coordinator replay through admission does not dispatch the same node twice', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-replay-'));
  try {
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const { parseAgentMarkdown } = await import('../../src/definitions/agents.ts');
    const { SddCoordinator } = await import('../../src/integration/sdd.ts');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const agent = parseAgentMarkdown('---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', '<test>');
    let starts = 0;
    const service = new SubagentService({
      admissions: new AdmissionStore(root),
      backend: {
        async start() {
          starts += 1;
          return { steer: async () => undefined, abort: async () => undefined, result: Promise.resolve({ structured: { verdict: 'pass', summary: 'ok', findings: [] }, output: 'ok' }) };
        },
      },
    });
    const store = new SddStore(root, 'delivery-3');
    const coordinator = new SddCoordinator({
      store,
      service,
      schemas: { reviewer: REVIEW_SCHEMA },
      allowedRoles: ['reviewer'],
      reviewRoles: ['reviewer'],
      findAgent: (id) => id === 'reviewer' ? agent : undefined,
    });
    const first = await coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'review', mode: 'foreground', cwd: '/tmp', correlation: 'node-x' });
    const second = await coordinator.execute({ role: 'reviewer', agentId: 'reviewer', task: 'review', mode: 'foreground', cwd: '/tmp', correlation: 'node-x' });
    assert.equal(starts, 1, 'the same node must not be dispatched twice');
    assert.equal(second.node.nodeId, first.node.nodeId, 'the node identity must be stable across replays');
    assert.equal(service.list().length, 1);
    await service.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
