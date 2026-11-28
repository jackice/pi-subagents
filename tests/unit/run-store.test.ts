import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RunStore } from '../../src/storage/run-store.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'task', mode: 'background', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, output: 'done', usage: { completeness: 'partial', input: 1 }, cleanup: 'confirmed', revision: 3,
};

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
