import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { planRepair } from '../../src/runtime/repair.ts';
import { StorageError } from '../../src/storage/atomic.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import {
  SubagentService,
  type AgentRun,
  type BackendInput,
  type BackendResult,
} from '../../src/runtime/subagent-service.ts';

const agent = parseAgentMarkdown('---\nname: worker\ndescription: work\ntools: read\n---\nwork\n', '/a.md');
const TERMINAL = new Set<AgentRun['state']>(['succeeded', 'failed', 'cancelled', 'interrupted']);

test('[P1-04] a terminal persist failure never re-dispatches the run after restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'p1-04-inline-'));
  try {
    const agentDir = path.join(root, 'agent');
    const store = new RunStore(agentDir);
    const started: BackendInput[] = [];
    const persist = (run: AgentRun): void => {
      if (TERMINAL.has(run.state)) throw new Error('ENOSPC: no space left on device');
      store.save(run);
    };
    const service = new SubagentService({
      agentDir,
      backend: {
        async start(input) {
          started.push(input);
          const { promise, resolve } = Promise.withResolvers<BackendResult>();
          resolve({ output: 'DONE', usage: { completeness: 'complete' } });
          return { steer: async () => undefined, abort: async () => undefined, result: promise };
        },
      },
      onBeforeStart: (run) => store.save(run, { index: false }),
      // 模拟 index.ts：onUpdate 吞掉持久化异常，终态写入失败时磁盘停留在旧状态
      onUpdate: (run) => {
        try { persist(run); } catch { /* UI/中间态写盘失败不影响执行 */ }
      },
      onPersist: persist,
    });
    const run = service.create({ agent, task: 'x', mode: 'background', cwd: root, sessionId: 's1' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /persist failed: ENOSPC/);
    assert.equal(started.length, 1);

    // 重启：磁盘只有旧的 running/starting 记录。恢复必须标记 interrupted/cleanup unknown，
    // 不能把旧记录当作可重新执行的任务。
    const reloaded = new RunStore(agentDir);
    const stale = reloaded.getLatest(run.runId);
    assert.ok(stale !== undefined);
    assert.ok(['queued', 'starting', 'running'].includes(stale.state), `unexpected stale state ${stale.state}`);

    const restartedStarts: BackendInput[] = [];
    const restarted = new SubagentService({
      backend: {
        async start(input) {
          restartedStarts.push(input);
          throw new Error('restart must not dispatch a new execution');
        },
      },
    });
    restarted.restore([stale]);
    const recovered = restarted.get(run.runId);
    assert.equal(recovered?.state, 'interrupted');
    assert.equal(recovered?.cleanup, 'unknown');
    assert.equal(recovered?.output, undefined);
    assert.equal(restartedStarts.length, 0);
    // 磁盘记录未被恢复路径伪装成成功
    reloaded.save(recovered as AgentRun);
    assert.equal(new RunStore(agentDir).getLatest(run.runId)?.state, 'interrupted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[P1-04] DURABILITY_UNCERTAIN after rename keeps the executed state and flags uncertainty', async () => {
  const fakeStarts: BackendInput[] = [];
  const service = new SubagentService({
    backend: {
      async start(input) {
        fakeStarts.push(input);
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        resolve({ output: 'DONE', usage: { completeness: 'complete' } });
        return { steer: async () => undefined, abort: async () => undefined, result: promise };
      },
    },
    onPersist: (run) => {
      if (run.state === 'succeeded') throw new StorageError('durability uncertain after rename: run.json: EACCES', 'DURABILITY_UNCERTAIN');
    },
  });
  const run = service.create({ agent, task: 'x', mode: 'background', cwd: '/tmp' });
  const settled = await service.wait(run.runId);
  // rename 已提交：执行状态不应被改写成 failed，只标记持久性未确认
  assert.equal(settled.state, 'succeeded');
  assert.equal(settled.output, 'DONE');
  assert.match(settled.error ?? '', /DURABILITY_UNCERTAIN/);
  assert.equal(settled.cleanup, 'unknown');
  assert.equal(fakeStarts.length, 1);
});

test('[P1-04] a succeeded terminal record with an unreleased slot is preserved for evidenced cleanup after restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'p1-04-terminal-slot-'));
  try {
    const agentDir = path.join(root, 'agent');
    const runId = 'run-terminal-slot';
    const attemptId = 'att-terminal-slot';
    const store = new RunStore(agentDir);
    const succeeded: AgentRun = {
      runId, attemptId, agentId: 'worker', task: 't', mode: 'background', state: 'succeeded',
      cwd: root, tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, output: 'DONE',
      usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 3,
    };
    store.save(succeeded);
    // 终态写入成功后、容量释放前崩溃：槽位仍被占用（unknown）
    const capacity = new GlobalCapacity(agentDir, 1);
    const reservation = capacity.reserve({ runId, attemptId });
    assert.ok(reservation !== undefined);
    assert.equal(capacity.markUnknown({ runId, attemptId }, reservation.token, 'cleanup unknown after succeeded'), true);

    // 重启后：结果仍是权威 succeeded，不重派；槽位作为待清理资源被明确报告
    const reloaded = new RunStore(agentDir);
    assert.equal(reloaded.get(runId, attemptId)?.state, 'succeeded');
    assert.equal(reloaded.get(runId, attemptId)?.output, 'DONE');
    const plan = planRepair(agentDir);
    assert.ok(plan.slots.some((slot) => slot.record?.ref.runId === runId && slot.action === 'keep-unknown'));
    assert.ok(plan.remainingUnknown.includes(`${runId}/${attemptId}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
