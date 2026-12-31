import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RunStore } from '../../src/storage/run-store.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'task', mode: 'background', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, output: 'done', usage: { completeness: 'partial', input: 1 }, cleanup: 'confirmed', revision: 3,
};

const writer = path.resolve('tests/fixtures/run-store-writer.mjs');

function runWriter(agentDir: string, prefix: string): Promise<number | null> {
  const child = spawn(process.execPath, [writer, agentDir, prefix, '50'], { stdio: 'ignore' });
  return new Promise((resolve) => child.on('exit', (code) => resolve(code)));
}

test('persists and reloads run snapshots', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    new RunStore(dir).save(run);
    const loaded = new RunStore(dir).list();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.output, 'done');
    assert.equal(loaded[0]?.usage.input, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('adopts a detached result after parent restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending' };
    new RunStore(dir).save(running);
    const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
    await mkdir(base, { recursive: true });
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'nonce-1' }), 'utf8');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'nonce-1', output: 'DETACHED_DONE', sessionPath: '/tmp/s.jsonl', usage: { modelRequests: 1 } }), 'utf8');
    const restored = new RunStore(dir).list()[0];
    assert.equal(restored?.state, 'succeeded');
    assert.equal(restored?.sessionPath, '/tmp/s.jsonl');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[P1-06] result evidence without a verifiable manifest nonce is never adopted as success', async () => {
  const cases: Array<{ name: string; manifest?: string; resultNonce?: string }> = [
    { name: 'missing manifest' },
    { name: 'corrupt manifest', manifest: '{not-json' },
    { name: 'manifest without nonce', manifest: JSON.stringify({ runId: 'r1' }) },
    { name: 'empty manifest nonce', manifest: JSON.stringify({ nonce: '' }) },
    { name: 'result nonce mismatch', manifest: JSON.stringify({ nonce: 'nonce-a' }), resultNonce: 'nonce-b' },
    { name: 'result without nonce', manifest: JSON.stringify({ nonce: 'nonce-a' }) },
  ];
  for (const entry of cases) {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-store-strict-'));
    try {
      const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending' };
      new RunStore(dir).save(running);
      const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
      await mkdir(base, { recursive: true });
      if (entry.manifest !== undefined) await writeFile(path.join(base, 'manifest.json'), entry.manifest, 'utf8');
      const result: Record<string, unknown> = { version: 1, runId: running.runId, attemptId: running.attemptId, output: 'UNVERIFIED', usage: { modelRequests: 1 } };
      if (entry.resultNonce !== undefined) result.nonce = entry.resultNonce;
      await writeFile(path.join(base, 'result.json'), JSON.stringify(result), 'utf8');
      const store = new RunStore(dir);
      const restored = store.list()[0];
      assert.equal(restored?.state, 'running', `${entry.name}: must stay non-terminal`);
      assert.equal(restored?.output, undefined, `${entry.name}: must not adopt output`);
      assert.equal(store.corrupt.some((report) => report.reason.includes('manifest nonce') || report.reason.includes('nonce')), true, `${entry.name}: must be reported as corrupt evidence`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('[T01] two processes writing 50 runs each keep all 100 attempts readable', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-mp-'));
  try {
    const codes = await Promise.all([runWriter(dir, 'a'), runWriter(dir, 'b')]);
    assert.deepEqual(codes, [0, 0]);
    const listed = new RunStore(dir).list();
    assert.equal(listed.length, 100, `expected 100 runs after interleaved writes, got ${listed.length}`);
    const ids = new Set(listed.map((entry) => entry.runId));
    assert.equal(ids.size, 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T01] every attempt of a run stays queryable by runId + attemptId', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-attempts-'));
  try {
    const store = new RunStore(dir);
    store.save({ ...run, attemptId: 'attempt-1', state: 'failed', revision: 2 });
    store.save({ ...run, attemptId: 'attempt-2', state: 'succeeded', revision: 3 });
    const reopened = new RunStore(dir);
    assert.deepEqual(reopened.listAttempts('r1').map((entry) => entry.attemptId).sort(), ['attempt-1', 'attempt-2']);
    assert.equal(reopened.get('r1', 'attempt-1')?.state, 'failed');
    assert.equal(reopened.get('r1', 'attempt-2')?.state, 'succeeded');
    assert.equal(reopened.getLatest('r1')?.attemptId, 'attempt-2');
    assert.equal(reopened.list().length, 1, 'list() must project the latest attempt per run');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] corrupt compat index is rebuilt from authoritative attempt records', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-corrupt-index-'));
  try {
    new RunStore(dir).save(run);
    await writeFile(path.join(dir, 'subagents', 'runtime', 'runs.json'), '{ this is not json', 'utf8');
    const listed = new RunStore(dir).list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.runId, 'r1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] corrupt authoritative record is quarantined instead of dropping history', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-quarantine-'));
  try {
    new RunStore(dir).save(run);
    const bad = path.join(dir, 'subagents', 'runs', 'r2', 'attempts', 'a2', 'run.json');
    await mkdir(path.dirname(bad), { recursive: true });
    await writeFile(bad, '{ broken', 'utf8');
    const store = new RunStore(dir);
    const listed = store.list();
    assert.deepEqual(listed.map((entry) => entry.runId), ['r1']);
    assert.equal(store.corrupt.length, 1);
    assert.equal(store.corrupt[0]?.path, bad);
    assert.equal(existsSync(bad), false, 'corrupt file must be moved out of the active path');
    const quarantined = await readdir(path.join(dir, 'subagents', 'quarantine'));
    assert.equal(quarantined.length, 1);
    const quarantinedFile = path.join(dir, 'subagents', 'quarantine', quarantined[0] as string);
    assert.equal(readFileSync(quarantinedFile, 'utf8'), '{ broken');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] terminal attempt is not overwritten by a stale non-terminal snapshot', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-terminal-'));
  try {
    const store = new RunStore(dir);
    store.save({ ...run, state: 'succeeded', cleanup: 'confirmed', revision: 5 });
    store.save({ ...run, state: 'running', endedAt: undefined, output: undefined, cleanup: 'pending', revision: 4 });
    store.save({ ...run, state: 'running', endedAt: undefined, output: undefined, cleanup: 'pending', revision: 6 });
    const loaded = new RunStore(dir).get('r1', 'a1');
    assert.equal(loaded?.state, 'succeeded');
    assert.equal(loaded?.revision, 5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] unsafe ids and symlinked attempt paths are rejected', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-unsafe-'));
  try {
    const store = new RunStore(dir);
    assert.throws(() => store.save({ ...run, runId: '../escape' }), /unsafe runId/);
    assert.throws(() => store.save({ ...run, attemptId: 'a/b' }), /unsafe attemptId/);
    const outside = await mkdtemp(path.join(tmpdir(), 'run-store-outside-'));
    try {
      await mkdir(path.join(dir, 'subagents', 'runs'), { recursive: true });
      const { symlink } = await import('node:fs/promises');
      await symlink(outside, path.join(dir, 'subagents', 'runs', 'r3'));
      const reopened = new RunStore(dir);
      assert.equal(reopened.getLatest('r3'), undefined);
      assert.equal(reopened.corrupt.some((entry) => entry.path.includes('r3')), true);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] compat index stays a derived view and is rewritten after rebuild', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-index-'));
  try {
    const store = new RunStore(dir);
    store.save(run);
    const index = JSON.parse(readFileSync(path.join(dir, 'subagents', 'runtime', 'runs.json'), 'utf8')) as AgentRun[];
    assert.equal(index.length, 1);
    await writeFile(path.join(dir, 'subagents', 'runtime', 'runs.json'), '[]', 'utf8');
    const reopened = new RunStore(dir);
    assert.equal(reopened.list().length, 1, 'authority survives index loss');
    assert.equal(reopened.writeIndex(), true);
    const repaired = JSON.parse(readFileSync(path.join(dir, 'subagents', 'runtime', 'runs.json'), 'utf8')) as AgentRun[];
    assert.equal(repaired.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] result evidence without a valid envelope never becomes success', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-envelope-'));
  try {
    const store = new RunStore(dir);
    const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending', revision: 2 };
    store.save(running);
    const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
    const resultPath = path.join(base, 'result.json');
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'n-t02' }), 'utf8');
    for (const payload of ['{}', 'null', JSON.stringify({ output: 'x' }), JSON.stringify({ version: 1, runId: 'other', attemptId: running.attemptId }), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, error: 42 })]) {
      await writeFile(resultPath, payload, 'utf8');
      const reopened = new RunStore(dir);
      const loaded = reopened.get(running.runId, running.attemptId);
      assert.notEqual(loaded?.state, 'succeeded', `payload must not be adopted as success: ${payload}`);
      assert.notEqual(loaded?.cleanup, 'confirmed', payload);
      assert.ok(reopened.corrupt.some((entry) => entry.path === resultPath), `invalid evidence must be reported: ${payload}`);
      await rm(resultPath, { force: true });
    }
    await writeFile(resultPath, JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'n-t02', output: 'OK' }), 'utf8');
    const valid = new RunStore(dir).get(running.runId, running.attemptId);
    assert.equal(valid?.state, 'succeeded');
    assert.equal(valid?.cleanup, 'confirmed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T01] a stale cached writer cannot overwrite a terminal attempt written by another process', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-cross-'));
  try {
    const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, cleanup: 'pending', revision: 2 };
    new RunStore(dir).save(running);
    const stale = new RunStore(dir); // 先加载 running 快照
    new RunStore(dir).save({ ...run, state: 'succeeded', cleanup: 'confirmed', revision: 5 });
    stale.save({ ...running, revision: 6 });
    const loaded = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(loaded?.state, 'succeeded', 'terminal state must survive a stale non-terminal writer');
    assert.equal(loaded?.revision, 5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T01] queuedCount sees records written by another process', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-queued-'));
  try {
    const reader = new RunStore(dir);
    assert.equal(reader.countByState('queued'), 0);
    new RunStore(dir).save({ ...run, runId: 'q1', attemptId: 'a1', state: 'queued', startedAt: undefined, endedAt: undefined, cleanup: 'pending', revision: 1 });
    new RunStore(dir).save({ ...run, runId: 'q2', attemptId: 'a1', state: 'queued', startedAt: undefined, endedAt: undefined, cleanup: 'pending', revision: 1 });
    assert.equal(reader.countByState('queued'), 2, 'queued records from other processes must be counted');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T01] countByState reflects state changes written by another process', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-refresh-'));
  try {
    const queued: AgentRun = { ...run, runId: 'q1', attemptId: 'a1', state: 'queued', startedAt: undefined, endedAt: undefined, cleanup: 'pending', revision: 1 };
    new RunStore(dir).save(queued);
    const reader = new RunStore(dir);
    assert.equal(reader.countByState('queued'), 1);
    new RunStore(dir).save({ ...queued, state: 'running', startedAt: 2, revision: 2 });
    assert.equal(reader.countByState('queued'), 0, 'a state change from another process must be observed');
    assert.equal(reader.countByState('running'), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] a recovered result with a forged manifest nonce is not adopted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-nonce-'));
  try {
    const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, cleanup: 'pending', revision: 2 };
    new RunStore(dir).save(running);
    const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'trusted-nonce' }), 'utf8');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'forged-nonce', output: 'FORGED' }), 'utf8');
    const forged = new RunStore(dir).get(running.runId, running.attemptId);
    assert.notEqual(forged?.state, 'succeeded', 'forged nonce must not become success');
    assert.equal(forged?.output, undefined);
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'trusted-nonce', output: 'TRUSTED' }), 'utf8');
    const trusted = new RunStore(dir).get(running.runId, running.attemptId);
    assert.equal(trusted?.state, 'succeeded');
    assert.equal(trusted?.output, 'TRUSTED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-01d] higher-revision failure cannot overwrite a persisted terminal success', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const store = new RunStore(dir);
    store.save({ ...run, state: 'succeeded', output: 'ok', cleanup: 'confirmed', revision: 5 });
    store.save({ ...run, state: 'failed', output: undefined, error: 'late failure', cleanup: 'unknown', revision: 9 });
    const current = store.get('r1', 'a1');
    assert.equal(current?.state, 'succeeded');
    assert.equal(current?.output, 'ok');
    const reloaded = new RunStore(dir).get('r1', 'a1');
    assert.equal(reloaded?.state, 'succeeded');
    assert.equal(reloaded?.output, 'ok');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-01e] terminal cleanup evidence can upgrade monotonically without changing content', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const store = new RunStore(dir);
    store.save({ ...run, state: 'failed', output: 'partial', error: 'boom', cleanup: 'unknown', revision: 5 });
    store.save({ ...run, state: 'failed', output: 'rewritten', error: 'other', cleanup: 'confirmed', revision: 6 });
    const current = store.get('r1', 'a1');
    assert.equal(current?.cleanup, 'confirmed');
    assert.equal(current?.output, 'partial');
    assert.equal(current?.error, 'boom');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-02b] identity-valid empty success envelope is not adopted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const running: AgentRun = { ...run, state: 'running', output: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending', revision: 1 };
    new RunStore(dir).save(running);
    const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
    await mkdir(base, { recursive: true });
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'nonce-1' }), 'utf8');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'nonce-1' }), 'utf8');
    const restored = new RunStore(dir);
    const current = restored.get(running.runId, running.attemptId);
    assert.notEqual(current?.state, 'succeeded');
    assert.equal(current?.cleanup, 'pending');
    assert.ok(restored.corrupt.some((report) => report.reason.includes('no output')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[DR-02c] schema-admitted success result must carry matching structured output', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const running: AgentRun = { ...run, outputSchema: schema, state: 'running', output: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending', revision: 1 };
    new RunStore(dir).save(running);
    const base = path.join(dir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
    await mkdir(base, { recursive: true });
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'nonce-1' }), 'utf8');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'nonce-1', output: 'plain text', cleanup: 'confirmed' }), 'utf8');
    const rejected = new RunStore(dir).get(running.runId, running.attemptId);
    assert.notEqual(rejected?.state, 'succeeded');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({ version: 1, runId: running.runId, attemptId: running.attemptId, nonce: 'nonce-1', output: '{"ok":true}', structured: { ok: true }, cleanup: 'confirmed' }), 'utf8');
    const adopted = new RunStore(dir).get(running.runId, running.attemptId);
    assert.equal(adopted?.state, 'succeeded');
    assert.equal(adopted?.cleanup, 'confirmed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[RR-03] restart adoption honours a persisted accepted-cancel intent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const cancelling: AgentRun = {
      ...run, state: 'cancelling', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 4,
    };
    new RunStore(dir).save(cancelling);
    const base = path.join(dir, 'subagents', 'runs', cancelling.runId, 'attempts', cancelling.attemptId);
    await mkdir(base, { recursive: true });
    await writeFile(path.join(base, 'manifest.json'), JSON.stringify({ nonce: 'nonce-cancel' }), 'utf8');
    await writeFile(path.join(base, 'result.json'), JSON.stringify({
      version: 1, runId: cancelling.runId, attemptId: cancelling.attemptId, nonce: 'nonce-cancel',
      output: 'late success', cleanup: 'confirmed',
    }), 'utf8');
    const restored = new RunStore(dir).get(cancelling.runId, cancelling.attemptId);
    assert.equal(restored?.state, 'cancelled', 'accepted cancel must not become success after restart');
    assert.equal(restored?.output, undefined, 'late result content is not promoted into the cancelled snapshot');
    assert.equal(restored?.cleanup, 'confirmed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[RR-01] result adoption re-reads authoritative cancel state under lock and never regresses revision', async () => {
  const { withRuntimeLockRetry } = await import('../../src/runtime/lock.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-'));
  try {
    const base: AgentRun = {
      ...run, state: 'running', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 1,
    };
    const storeA = new RunStore(dir);
    storeA.save(base);
    storeA.get(base.runId, base.attemptId); // load stale running revision 1 into storeA cache
    const baseDir = path.join(dir, 'subagents', 'runs', base.runId, 'attempts', base.attemptId);
    await mkdir(baseDir, { recursive: true });
    await writeFile(path.join(baseDir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-race' }), 'utf8');
    await writeFile(path.join(baseDir, 'result.json'), JSON.stringify({
      version: 1, runId: base.runId, attemptId: base.attemptId, nonce: 'nonce-race', output: 'late success', cleanup: 'confirmed',
    }), 'utf8');
    // Another controller persists an accepted-cancel state after storeA cached the old running snapshot.
    new RunStore(dir).save({ ...base, state: 'cancelling', revision: 3, cleanup: 'pending' });
    withRuntimeLockRetry(dir, () => {
      (storeA as unknown as { adoptResultIfPresentLocked(runId: string, attemptId: string): void }).adoptResultIfPresentLocked(base.runId, base.attemptId);
    });
    const disk = new RunStore(dir).get(base.runId, base.attemptId);
    assert.equal(disk?.state, 'cancelled');
    assert.equal(disk?.output, undefined);
    assert.ok((disk?.revision ?? 0) >= 4, 'revision must advance from the authoritative record');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R05] cancelling intent cannot be overwritten by a late success save', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-r05-'));
  try {
    const base: AgentRun = {
      ...run, state: 'running', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 1,
    };
    new RunStore(dir).save(base);
    new RunStore(dir).save({ ...base, state: 'cancelling', revision: 3, cleanup: 'pending' });
    const receipt = new RunStore(dir).commit({ ...base, state: 'succeeded', output: 'late success', cleanup: 'confirmed', revision: 3 });
    assert.notEqual(receipt.run.state, 'succeeded', JSON.stringify(receipt));
    assert.equal(receipt.run.output, undefined, JSON.stringify(receipt));
    const disk = new RunStore(dir).get(base.runId, base.attemptId);
    assert.notEqual(disk?.state, 'succeeded');
    assert.equal(disk?.output, undefined);
    assert.ok((disk?.revision ?? 0) >= 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R08] lock contention during result adoption does not permanently disable retry', async () => {
  const { withRuntimeLock } = await import('../../src/runtime/lock.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-r08-'));
  try {
    const base: AgentRun = {
      ...run, state: 'running', output: undefined, structured: undefined, endedAt: undefined, sessionPath: undefined, cleanup: 'pending', revision: 1,
    };
    new RunStore(dir).save(base);
    const baseDir = path.join(dir, 'subagents', 'runs', base.runId, 'attempts', base.attemptId);
    await mkdir(baseDir, { recursive: true });
    await writeFile(path.join(baseDir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-r08' }), 'utf8');
    await writeFile(path.join(baseDir, 'result.json'), JSON.stringify({
      version: 1, runId: base.runId, attemptId: base.attemptId, nonce: 'nonce-r08', output: 'R08_DONE', cleanup: 'confirmed',
    }), 'utf8');
    const store = new RunStore(dir);
    withRuntimeLock(dir, () => {
      assert.throws(() => store.get(base.runId, base.attemptId), (error: unknown) => {
        return error instanceof Error && 'code' in error && error.code === 'LOCK_HELD';
      });
    });
    const retried = store.get(base.runId, base.attemptId);
    assert.equal(retried?.state, 'succeeded');
    assert.equal(retried?.output, 'R08_DONE');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R07] terminal interrupted/unknown upgrades only cleanup from verified result evidence', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-r07-'));
  try {
    const base: AgentRun = {
      ...run, state: 'interrupted', output: undefined, structured: undefined, error: 'cancel timeout', endedAt: 3, cleanup: 'unknown', revision: 5,
    };
    new RunStore(dir).save(base);
    const baseDir = path.join(dir, 'subagents', 'runs', base.runId, 'attempts', base.attemptId);
    await mkdir(baseDir, { recursive: true });
    await writeFile(path.join(baseDir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-r07' }), 'utf8');
    await writeFile(path.join(baseDir, 'result.json'), JSON.stringify({
      version: 1, runId: base.runId, attemptId: base.attemptId, nonce: 'nonce-r07', output: 'late output', cleanup: 'confirmed',
    }), 'utf8');
    const upgraded = new RunStore(dir).get(base.runId, base.attemptId);
    assert.equal(upgraded?.state, 'interrupted');
    assert.equal(upgraded?.output, undefined);
    assert.equal(upgraded?.error, 'cancel timeout');
    assert.equal(upgraded?.cleanup, 'confirmed');
    assert.ok((upgraded?.revision ?? 0) > 5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S04] confirmed terminal cleanup cannot be downgraded by a higher-revision stale message', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-s04-'));
  try {
    const confirmed: AgentRun = { ...run, state: 'cancelled', output: undefined, error: 'cancelled', cleanup: 'confirmed', revision: 3 };
    const store = new RunStore(dir);
    store.save(confirmed);
    const receipt = store.commit({ ...confirmed, cleanup: 'unknown', revision: 4 });
    assert.equal(receipt.run.cleanup, 'confirmed');
    assert.equal(receipt.run.revision, 3);
    const disk = new RunStore(dir).get(confirmed.runId, confirmed.attemptId);
    assert.equal(disk?.cleanup, 'confirmed');
    assert.equal(disk?.revision, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T04] stale restore inference cannot overwrite newer running authority or its resource references', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-t04-'));
  try {
    const queued: AgentRun = {
      ...run, state: 'queued', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 1,
    };
    new RunStore(dir).save(queued);
    const running: AgentRun = {
      ...run, state: 'running', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 10,
      startedAt: 2, lastTool: 'grep', reservation: { slot: 1, token: 'live-token' }, workspaceClaimRef: 'claim-live',
    };
    new RunStore(dir).save(running);
    const staleStore = new RunStore(dir);
    const inferred: AgentRun = { ...queued, state: 'interrupted', cleanup: 'unknown', endedAt: 11, error: 'parent session ended before completion', revision: 2 };
    const receipt = staleStore.commit(inferred);
    assert.equal(receipt.status, 'conflict');
    assert.equal(receipt.run.state, 'running');
    const disk = new RunStore(dir).get(queued.runId, queued.attemptId);
    assert.equal(disk?.state, 'running');
    assert.equal(disk?.revision, 10);
    assert.deepEqual(disk?.reservation, { slot: 1, token: 'live-token' });
    assert.equal(disk?.workspaceClaimRef, 'claim-live');
    assert.equal(disk?.lastTool, 'grep');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[U01] expectedRevision CAS rejects adjacent and larger stale restore snapshots; matching commit succeeds', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-store-u01-'));
  try {
    for (const runningRevision of [2, 3, 10]) {
      const runId = `u01-${runningRevision}`;
      const attemptId = 'a1';
      const base: AgentRun = {
        ...run, runId, attemptId, state: 'queued', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 1,
      };
      new RunStore(dir).save(base);
      new RunStore(dir).save({
        ...base, state: 'running', startedAt: 2, revision: runningRevision, reservation: { slot: 1, token: `token-${runningRevision}` }, lastTool: 'read',
      }, { expectedRevision: 1 });
      const inferred: AgentRun = {
        ...base, state: 'interrupted', cleanup: 'unknown', error: 'parent session ended before completion', endedAt: 3, revision: 2,
      };
      const receipt = new RunStore(dir).commit(inferred);
      assert.equal(receipt.status, 'conflict', `rev ${runningRevision}`);
      assert.equal(receipt.run.state, 'running');
      assert.equal(receipt.run.revision, runningRevision);
      assert.deepEqual(receipt.run.reservation, { slot: 1, token: `token-${runningRevision}` });
      assert.equal(receipt.run.lastTool, 'read');
      const disk = new RunStore(dir).get(runId, attemptId);
      assert.equal(disk?.state, 'running');
      assert.equal(disk?.revision, runningRevision);
      assert.deepEqual(disk?.reservation, { slot: 1, token: `token-${runningRevision}` });
    }
    const legal: AgentRun = {
      ...run, runId: 'u01-legal', attemptId: 'a1', state: 'queued', output: undefined, structured: undefined, endedAt: undefined, cleanup: 'pending', revision: 1,
    };
    new RunStore(dir).save(legal);
    const committed = new RunStore(dir).commit({ ...legal, state: 'running', startedAt: 2, revision: 2 }, { expectedRevision: 1 });
    assert.equal(committed.status, 'committed');
    assert.equal(committed.run.state, 'running');
    const wrong = new RunStore(dir).commit({ ...legal, state: 'succeeded', output: 'X', cleanup: 'confirmed', revision: 3 }, { expectedRevision: 1 });
    assert.equal(wrong.status, 'conflict');
    const legalDisk = new RunStore(dir).get('u01-legal', 'a1');
    assert.equal(legalDisk?.state, 'running');
    assert.equal(legalDisk?.revision, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
