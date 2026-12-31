import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { StorageError } from '../../src/storage/atomic.ts';
import { createPersistTransition } from '../../src/storage/persist-transition.ts';
import { RunStore } from '../../src/storage/run-store.ts';

const running: AgentRun = {
  runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 't', mode: 'background', state: 'running',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
};

test('[P1-04] persist dedup only advances after a successful save and tracks cleanup/error changes', {
  skip: process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0,
}, async () => {
  const agentDir = await mkdtemp(path.join(realpathSync(tmpdir()), 'persist-transition-'));
  const attemptDir = path.join(agentDir, 'subagents', 'runs', running.runId, 'attempts', running.attemptId);
  try {
    const store = new RunStore(agentDir);
    const persist = createPersistTransition(store);
    assert.equal(persist(running), true);
    assert.equal(persist({ ...running, revision: 2 }), false, 'same signature must be deduped');

    const terminal: AgentRun = { ...running, state: 'succeeded', cleanup: 'confirmed', output: 'DONE', endedAt: 3, revision: 2 };
    assert.equal(persist(terminal), true);

    // 模拟终态写入 rename 后目录 fsync 失败
    await chmod(attemptDir, 0o300);
    const uncertain: AgentRun = { ...terminal, cleanup: 'unknown', error: 'DURABILITY_UNCERTAIN: fsync failed', revision: 3 };
    assert.throws(() => persist(uncertain), (error: unknown) => {
      assert.ok(error instanceof StorageError);
      assert.equal(error.code, 'DURABILITY_UNCERTAIN');
      return true;
    });
    await chmod(attemptDir, 0o700);
    // 失败不记录签名：恢复可写后，同一签名的清理/不确定性标记必须落盘
    assert.equal(persist(uncertain), true);
    const reloaded = new RunStore(agentDir).get(running.runId, running.attemptId);
    assert.equal(reloaded?.state, 'succeeded');
    assert.equal(reloaded?.cleanup, 'confirmed', 'confirmed cleanup is monotonic even when a durability uncertainty marker is recorded');
    assert.match(reloaded?.error ?? '', /DURABILITY_UNCERTAIN/);
  } finally {
    await chmod(attemptDir, 0o700).catch(() => undefined);
    await rm(agentDir, { recursive: true, force: true });
  }
});
