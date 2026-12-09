import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import type { AdmissionRecord } from '../../src/storage/admission-store.ts';
import { formatUsage, projectAttempt, projectDelegations, statePresentation } from '../../src/ui/projection.ts';

function run(index: number, changes: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: `run-${index}`, attemptId: `initial-${index}`, agentId: 'reviewer', task: 'same task',
    mode: 'background', state: 'succeeded', cwd: '/tmp', tools: [], queuedAt: 1000,
    startedAt: 2000, endedAt: 4000 - index, sessionId: 'session', branchId: 'branch',
    usage: { completeness: 'unknown' }, cleanup: 'confirmed', revision: 9, ...changes,
  };
}

function admission(count: number): AdmissionRecord {
  return {
    version: 1, admissionId: 'admission', requestId: 'request', requestDigest: 'digest', delegationId: 'delegation',
    goal: 'Review change', mode: 'background', owner: { sessionId: 'session', branchId: 'branch' }, createdAt: 999,
    members: Array.from({ length: count }, (_, index) => ({
      index, name: `Reviewer ${index + 1}`, agentId: 'reviewer', runId: `run-${index}`, initialAttemptId: `initial-${index}`,
      task: 'same task', cwd: '/tmp', tools: [],
    })),
  };
}

for (const size of [2, 4]) {
  test(`[U04] ${size} reverse completions keep request slots even with repeated agent IDs`, () => {
    const record = admission(size);
    const runs = Array.from({ length: size }, (_, index) => run(index)).reverse();
    const stale = { ...runs[0]!, state: 'running' as const, revision: 3 };
    const [group] = projectDelegations([...runs, runs[0]!, stale], [record], 5000);
    assert.equal(group?.key, record.delegationId);
    assert.equal(group?.createdAt, record.createdAt);
    assert.deepEqual(group?.members.map(({ itemIndex, name, ref }) => [itemIndex, name, ref?.attemptId]),
      record.members.map((member) => [member.index, member.name, member.initialAttemptId]));
    assert.equal(group?.terminalCount, size);
    assert.equal(group?.successCount, size);
  });
}

test('[U04] a missing member stays in its slot and has no control ref; legacy and unavailable are distinct', () => {
  const own = run(0);
  const legacy = run(7);
  const grouped = projectDelegations([own, legacy], [admission(2)], 5000);
  const group = grouped.find(({ key }) => key === 'delegation');
  const missing = group?.members[1];
  assert.deepEqual([missing?.itemIndex, missing?.state, missing?.availability, missing?.ref], [1, 'missing', 'unknown', undefined]);
  assert.deepEqual([group?.successCount, group?.unknownCount], [1, 1]);
  assert.deepEqual(grouped.filter(({ association }) => association === 'legacy').map(({ key }) => key), ['legacy:run-7']);
  const [other] = projectDelegations([legacy], undefined, 5000);
  assert.equal(other?.association, 'unavailable');
  assert.doesNotMatch(other?.key ?? '', /^legacy:/u);
  assert.equal(other?.members[0]?.state, 'succeeded', 'read failure is not an execution failure');
});

test('[U04] conflicting exact admission claims or unrelated same-run snapshots never get attributed by time', () => {
  const first = admission(1);
  const second = { ...first, admissionId: 'other', delegationId: 'other-group', createdAt: first.createdAt + 1000 };
  for (const current of [run(0), run(0, { attemptId: 'unrelated' })]) {
    const groups = projectDelegations([current], [second, first], 5000);
    assert.deepEqual(groups.map(({ members, successCount, unknownCount }) => [members[0]?.ref, successCount, unknownCount]),
      [[undefined, 0, 1], [undefined, 0, 1]]);
    assert.ok(groups.every(({ members }) => members[0]?.state === 'ambiguous'));
  }
});

test('[U05] an authorized resume lineage keeps the original group, and evidence of reuse never replaces it', () => {
  const original = run(0, { state: 'failed' });
  const previous = run(0, { state: 'failed', attemptId: 'middle', parentRunId: original.runId, reusedFrom: { runId: original.runId, attemptId: original.attemptId } });
  const resumed = run(0, {
    runId: 'operation-derived-run', state: 'running', task: 'retry task', attemptId: 'resumed', parentRunId: original.runId,
    reusedFrom: { runId: previous.runId, attemptId: previous.attemptId }, endedAt: undefined,
  });
  const reuse = run(7, {
    reusedFrom: { runId: original.runId, attemptId: original.attemptId }, reuseKey: 'verified-reuse-key',
    usage: { completeness: 'complete', modelRequests: 0 },
  });
  const first = admission(2);
  const resumeReceipt = {
    ...first, admissionId: 'resume-admission', delegationId: 'resume-delegation',
    members: [{ ...first.members[0]!, runId: resumed.runId, initialAttemptId: resumed.attemptId, task: resumed.task }],
  };
  const groups = projectDelegations([original, resumed, run(1), reuse], [first, resumeReceipt], 5000, [previous]);
  const root = groups.find(({ key }) => key === first.delegationId);
  assert.deepEqual(root?.members.map(({ ref, task, name }) => [ref?.runId, ref?.attemptId, task, name]), [
    ['operation-derived-run', 'resumed', 'retry task', 'Reviewer 1'], ['run-1', 'initial-1', 'same task', 'Reviewer 2'],
  ]);
  assert.ok(!groups.some(({ key }) => key === resumeReceipt.delegationId));
  const reused = groups.find(({ association }) => association === 'reuse')?.members[0];
  assert.deepEqual(reused?.ref, { runId: 'run-7', attemptId: 'initial-7' });
  assert.deepEqual(reused?.usage, { completeness: 'complete', modelRequests: 0 });
  assert.equal(projectAttempt(original, 5000).ref?.attemptId, 'initial-0');
});

test('[U05] missing authorized lineage never promotes an old snapshot or attaches a new run by matching task', () => {
  const original = run(0);
  const resumed = run(0, {
    attemptId: 'current', parentRunId: original.runId,
    reusedFrom: { runId: original.runId, attemptId: 'not-visible' },
  });
  const [group] = projectDelegations([resumed], [admission(1)], 5000, [original]);
  assert.deepEqual([group?.members[0]?.state, group?.members[0]?.ref], ['ambiguous', undefined]);
});

test('[U06] disconnection preserves raw state and does not increment terminal success; verdict and cleanup stay independent', () => {
  const reviewed = run(0, { verdict: 'fail', usage: { completeness: 'partial', input: 37 } });
  const detached = run(1, { state: 'running', availability: 'unknown', cleanup: 'unknown', endedAt: undefined });
  const [group] = projectDelegations([reviewed, detached, run(2, { state: 'cancelled' }), run(3, { state: 'interrupted' })],
    [admission(4)], 30_000);
  const [review, disconnected] = group?.members ?? [];
  assert.deepEqual([review?.state, review?.verdict, review?.cleanup, review?.elapsedMs, review?.queueMs], ['succeeded', 'fail', 'confirmed', 2000, 1000]);
  assert.deepEqual([disconnected?.state, disconnected?.availability, disconnected?.cleanup, disconnected?.elapsedMs], ['running', 'unknown', 'unknown', undefined]);
  assert.deepEqual([group?.terminalCount, group?.successCount, group?.failedCount, group?.cancelledCount, group?.unknownCount], [3, 1, 1, 1, 1]);
  assert.equal(statePresentation('running', 'unknown').active, false);
  assert.match(statePresentation('running', 'unknown').label, /disconnected|unknown/u);
  assert.notEqual(statePresentation('cancelled').status, 'success');
  assert.match(formatUsage(review?.usage), /partial.*37 input/u);
  assert.doesNotMatch(formatUsage(review?.usage), /output|total|responses/u);
  assert.match(formatUsage({ completeness: 'complete', input: 45, output: 5, cacheRead: 8, modelRequests: 2 }), /50 total.*2 responses \(observed\)/u);
  assert.equal(formatUsage({ completeness: 'unknown' }), '—');
  assert.equal(projectAttempt({ ...reviewed, genericSchema: true }, 30_000).verdict, undefined);
});
