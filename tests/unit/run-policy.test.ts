import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { REVIEW_SCHEMA } from '../../src/definitions/review-schema.ts';
import { classifyCapacityReserveFailure } from '../../src/runtime/capacity.ts';
import { RuntimeLockError } from '../../src/runtime/lock.ts';
import { buildRunRecord, copyRun, isTerminalRunState } from '../../src/runtime/run-policy.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const worker = parseAgentMarkdown('---\nname: worker\ndescription: work\ntools: read\n---\nwork\n', '/a.md');
const reviewer = parseAgentMarkdown('---\nname: reviewer\ndescription: review\ntools: read\n---\nreview\n', '/r.md');

test('[P2-3] isTerminalRunState matches exactly the settled states', () => {
  for (const state of ['succeeded', 'failed', 'cancelled', 'interrupted'] as const) assert.equal(isTerminalRunState(state), true);
  for (const state of ['queued', 'starting', 'running', 'cancelling'] as const) assert.equal(isTerminalRunState(state), false);
});

test('[P2-3] buildRunRecord keeps defaults and review schema policy', () => {
  const base = buildRunRecord({ agent: worker, task: 't', mode: 'background', cwd: '/tmp' });
  assert.equal(base.state, 'queued');
  assert.equal(base.cleanup, 'pending');
  assert.equal(base.revision, 1);
  assert.equal(base.outputSchema, undefined);
  assert.equal(base.tools, worker.tools);
  assert.ok(base.runId.length > 0);
  assert.ok(base.attemptId.length > 0);

  const review = buildRunRecord({ agent: reviewer, task: 't', mode: 'background', cwd: '/tmp' });
  assert.equal(review.outputSchema, REVIEW_SCHEMA);

  const generic = buildRunRecord({ agent: reviewer, task: 't', mode: 'background', cwd: '/tmp', genericSchema: true });
  assert.equal(generic.genericSchema, true);
  assert.equal(generic.outputSchema, undefined);

  const explicit = buildRunRecord({ agent: worker, task: 't', mode: 'background', cwd: '/tmp', runId: 'r1', attemptId: 'a1', inputPaths: ['/x'] });
  assert.equal(explicit.runId, 'r1');
  assert.equal(explicit.attemptId, 'a1');
  assert.deepEqual(explicit.inputPaths, ['/x']);
});

test('[P2-3] copyRun isolates nested usage from internal state', () => {
  const run: AgentRun = {
    runId: 'r', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'queued',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  };
  const copy = copyRun(run);
  assert.notEqual(copy, run);
  assert.notEqual(copy.usage, run.usage);
  copy.usage.input = 10;
  assert.equal(run.usage.input, undefined);
});

test('[P2-3] only brief lock contention is retried for capacity reserve', () => {
  assert.equal(classifyCapacityReserveFailure(new RuntimeLockError('held', 'LOCK_HELD')), 'retry-lock');
  assert.equal(classifyCapacityReserveFailure(new RuntimeLockError('unsupported', 'UNSUPPORTED_AGENT_DIR')), 'fail');
  assert.equal(classifyCapacityReserveFailure(new Error('EACCES')), 'fail');
  assert.equal(classifyCapacityReserveFailure(undefined), 'fail');
});

test('[DR-12] copyRun deep-freezes nested structured results', () => {
  const run: AgentRun = {
    runId: 'r', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'succeeded',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 1,
    structured: { verdict: 'fail', nested: { score: 1 } },
  };
  const first = copyRun(run);
  assert.throws(() => {
    (first.structured as { verdict: string }).verdict = 'pass';
  }, TypeError);
  assert.equal((first.structured as { verdict: string }).verdict, 'fail');
  const second = copyRun(run);
  assert.equal((second.structured as { verdict: string }).verdict, 'fail');
  assert.equal(copyRun(second).structured, second.structured, 'frozen payload is reused without copying');
});
