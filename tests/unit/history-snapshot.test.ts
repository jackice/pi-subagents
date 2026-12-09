import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { buildHistorySnapshot } from '../../src/integration/history-snapshot.ts';
import { RunStore } from '../../src/storage/run-store.ts';

function run(overrides: Partial<AgentRun> & Pick<AgentRun, 'runId' | 'attemptId'>): AgentRun {
  return {
    agentId: 'reviewer', task: 't', mode: 'foreground', state: 'succeeded', cwd: '/tmp', tools: ['read'],
    queuedAt: 1, startedAt: 2, endedAt: 3, cleanup: 'confirmed', usage: { completeness: 'partial' }, revision: 1,
    sessionId: 'session', branchId: 'branch', ...overrides,
  } as AgentRun;
}

async function writeAttempt(agentDir: string, value: AgentRun): Promise<void> {
  const dir = path.join(agentDir, 'subagents', 'runs', value.runId, 'attempts', value.attemptId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'run.json'), JSON.stringify(value));
}

const scope = { sessionId: 'session', branches: new Set(['root', 'branch']), leaf: 'branch' };

test('[H2] History 快照包含同 run 的旧 attempt 并按 endedAt 稳定分页', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'history-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-old', endedAt: 10 }));
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-new', endedAt: 20 }));
  await writeAttempt(dir, run({ runId: 'run-b', attemptId: 'attempt-b', endedAt: 20 }));
  await writeAttempt(dir, run({ runId: 'run-other', attemptId: 'attempt-other', endedAt: 30, sessionId: 'other' }));
  await writeAttempt(dir, run({ runId: 'run-live', attemptId: 'attempt-live', state: 'running', endedAt: undefined }));

  const first = buildHistorySnapshot(store, scope, { limit: 2, offset: 0 });
  assert.equal(first.kind, 'ok');
  if (first.kind !== 'ok') return;
  assert.deepEqual(first.rows.map((entry) => `${entry.runId}/${entry.attemptId}`), ['run-a/attempt-new', 'run-b/attempt-b'].sort());
  assert.equal(first.total, 3);
  assert.equal(first.hasMore, true);
  assert.equal(first.rows.some((entry) => entry.runId === 'run-other' || entry.runId === 'run-live'), false);

  const second = buildHistorySnapshot(store, scope, { limit: 2, offset: 2 });
  assert.equal(second.kind, 'ok');
  if (second.kind !== 'ok') return;
  assert.deepEqual(second.rows.map((entry) => entry.attemptId), ['attempt-old']);
  assert.equal(second.hasMore, false);
});

test('[H2] 授权集合先于筛选/排序，无 scope 不伪装为空历史', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'history-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-a' }));

  const forbidden = buildHistorySnapshot(store, undefined, { limit: 20, offset: 0 });
  assert.equal(forbidden.kind, 'forbidden');
  const emptyScope = buildHistorySnapshot(store, { ...scope, sessionId: 'nobody' }, { limit: 20, offset: 0 });
  assert.equal(emptyScope.kind, 'ok');
  if (emptyScope.kind === 'ok') assert.equal(emptyScope.rows.length, 0);
});

test('[H2] 精确 attempt 历史不因 resume 折叠，缺失 endedAt 回退 queuedAt 并标记', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'history-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-a', endedAt: 50 }));
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-b', endedAt: undefined, queuedAt: 60, state: 'cancelled' }));

  const snapshot = buildHistorySnapshot(store, scope, { limit: 20, offset: 0 });
  assert.equal(snapshot.kind, 'ok');
  if (snapshot.kind !== 'ok') return;
  assert.deepEqual(snapshot.rows.map((entry) => entry.attemptId), ['attempt-b', 'attempt-a']);
  assert.equal(snapshot.rows[0]?.timestampSource, 'queuedAt');
  assert.equal(snapshot.rows[1]?.timestampSource, 'endedAt');
});

test('[H2] limit/offset 越界与损坏记录有明确结果', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'history-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-a' }));
  const corruptDir = path.join(dir, 'subagents', 'runs', 'run-bad', 'attempts', 'attempt-bad');
  await mkdir(corruptDir, { recursive: true });
  await writeFile(path.join(corruptDir, 'run.json'), '{bad');

  assert.equal(buildHistorySnapshot(store, scope, { limit: 0, offset: 0 }).kind, 'usage');
  assert.equal(buildHistorySnapshot(store, scope, { limit: 501, offset: 0 }).kind, 'usage');
  assert.equal(buildHistorySnapshot(store, scope, { limit: 20, offset: -1 }).kind, 'usage');
  const snapshot = buildHistorySnapshot(store, scope, { limit: 20, offset: 0 });
  assert.equal(snapshot.kind, 'ok');
  if (snapshot.kind === 'ok') assert.equal(snapshot.corrupt, 1);
});
