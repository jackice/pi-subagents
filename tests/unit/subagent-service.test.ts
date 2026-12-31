import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import type { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { RuntimeLockError } from '../../src/runtime/lock.ts';
import {
  SubagentRuntimeError,
  SubagentService,
  type BackendHandle,
  type BackendInput,
  type BackendResult,
  type AgentRun,
} from '../../src/runtime/subagent-service.ts';

const agent = parseAgentMarkdown('---\nname: worker\ndescription: work\ntools: read\n---\nwork\n', '/a.md');

function controlledBackend(): {
  backend: { start(input: BackendInput): Promise<BackendHandle> };
  starts: BackendInput[];
  handles: Array<{ input: BackendInput; handle: BackendHandle; finish(result: BackendResult): void }>;
} {
  const starts: BackendInput[] = [];
  const handles: Array<{ input: BackendInput; handle: BackendHandle; finish(result: BackendResult): void }> = [];
  return {
    starts,
    handles,
    backend: {
      async start(input) {
        starts.push(input);
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        const handle: BackendHandle = {
          steer: async () => undefined,
          abort: async () => undefined,
          result: promise,
        };
        handles.push({ input, handle, finish: resolve });
        return handle;
      },
    },
  };
}

test('runs foreground and records output', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const pending = service.run({ agent, task: 'do it', mode: 'foreground', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.handles.length, 1);
  fake.handles[0]?.finish({ output: 'done', usage: { input: 1, output: 2, modelRequests: 1 } });
  const run = await pending;
  assert.equal(run.state, 'succeeded');
  assert.equal(run.output, 'done');
  assert.equal(run.usage.input, 1);
  assert.equal(run.cleanup, 'confirmed');
});

test('queues above concurrency and reports queue full', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend, maxConcurrent: 1, maxQueued: 1 });
  const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  assert.throws(() => service.create({ agent, task: 'c', mode: 'background', cwd: '/tmp' }), /queue is full/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.handles.length, 1);
  fake.handles[0]?.finish({ output: 'a' });
  await service.wait(first.runId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.handles.length, 2);
  fake.handles[1]?.finish({ output: 'b' });
});

test('cancels a queued run without starting it', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend, maxConcurrent: 1 });
  const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  const queued = service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await service.cancel(queued.runId)).state, 'cancelled');
  assert.equal(fake.starts.length, 1);
  fake.handles[0]?.finish({ output: 'a' });
  await service.wait(first.runId);
});

test('cancels active work and rejects steer when not running', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const run = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  await service.steer(run.runId, 'hint');
  fake.handles[0]?.finish({ output: 'ignored-after-cancel' });
  const cancelled = await service.cancel(run.runId);
  assert.equal(cancelled.state, 'cancelled');
  await assert.rejects(() => service.steer(run.runId, 'too late'), /not steerable/);
});

test('miss errors are explicit', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  await assert.rejects(() => service.wait('missing'), /run not found/);
  await assert.rejects(() => service.steer('missing', 'x'), /run not found/);
  await assert.rejects(() => service.cancel('missing'), /run not found/);
  assert.ok(new SubagentRuntimeError('x', 'TEST') instanceof Error);
});

test('restores unfinished runs as interrupted', () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  service.restore([{
    runId: 'old', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  }]);
  const run = service.get('old');
  assert.equal(run?.state, 'interrupted');
  assert.equal(run?.cleanup, 'unknown');
  assert.match(run?.error ?? '', /parent session ended/);
});

test('reattaches an external running run and settles it', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const { promise, resolve } = Promise.withResolvers<{ output?: string }>();
  const handle = {
    steer: async () => undefined,
    abort: async () => undefined,
    result: promise,
  };
  service.reattach({
    runId: 'reattached', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  }, handle);
  assert.equal(service.get('reattached')?.state, 'running');
  resolve({ output: 'REATTACHED' });
  const run = await service.wait('reattached');
  assert.equal(run.state, 'succeeded');
  assert.equal(run.output, 'REATTACHED');
});

test('createMany is atomic and preserves capacity checks', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend, maxConcurrent: 1, maxQueued: 1, maxBatch: 2 });
  assert.throws(() => service.createMany([
    { agent, task: 'a', mode: 'background', cwd: '/tmp' },
    { agent, task: 'b', mode: 'background', cwd: '/tmp' },
  ]), /queue is full/);
  assert.equal(service.list().length, 0);
  assert.equal(fake.starts.length, 0);
  const runs = service.createMany([{ agent, task: 'a', mode: 'background', cwd: '/tmp' }]);
  assert.equal(runs.length, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.handles.length, 1);
  fake.handles[0]?.finish({ output: 'A' });
  await service.wait(runs[0]?.runId as string);
});

test('reattached cancellation preserves the session path', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const { promise, resolve } = Promise.withResolvers<BackendResult>();
  service.reattach({
    runId: 'cancel-session', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  }, { steer: async () => undefined, abort: async () => undefined, result: promise });
  const cancelling = service.cancel('cancel-session');
  resolve({ error: 'cancelled', sessionPath: '/tmp/kept.jsonl' });
  const run = await cancelling;
  assert.equal(run.state, 'cancelled');
  assert.equal(run.sessionPath, '/tmp/kept.jsonl');
});

test('cancelling during startup aborts the late backend handle', async () => {
  const { promise: startPromise, resolve: resolveStart } = Promise.withResolvers<BackendHandle>();
  const aborts: string[] = [];
  let finish: ((result: BackendResult) => void) | undefined;
  const service = new SubagentService({
    backend: {
      start: async () => startPromise,
    },
  });
  const run = service.create({ agent, task: 'slow start', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const accepted = await service.cancel(run.runId);
  assert.equal(accepted.state, 'cancelling');
  const { promise: resultPromise, resolve: resolveResult } = Promise.withResolvers<BackendResult>();
  finish = resolveResult;
  resolveStart({
    steer: async () => undefined,
    abort: async () => { aborts.push(run.runId); },
    result: resultPromise,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(aborts, [run.runId]);
  finish?.({ error: 'cancelled', sessionPath: '/tmp/late.jsonl' });
  const cancelled = await service.wait(run.runId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.sessionPath, '/tmp/late.jsonl');
});

test('a failed terminal persist does not publish an uncommitted failed terminal', async () => {
  const fake = controlledBackend();
  let settledCalls = 0;
  const service = new SubagentService({
    backend: fake.backend,
    onPersist: () => { throw new Error('disk full'); },
    onSettled: () => { settledCalls += 1; },
  });
  const run = service.create({ agent, task: 'x', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  fake.handles[0]?.finish({ output: 'DONE' });
  await assert.rejects(() => service.wait(run.runId), /PERSISTENCE_PENDING: terminal outcome was not persisted: disk full/);
  assert.equal(service.get(run.runId)?.state, 'running');
  assert.equal(settledCalls, 0);
});

test('cancel deadline keeps cleanup unknown when abort hangs', async () => {
  const service = new SubagentService({
    backend: {
      async start() {
        return { steer: async () => undefined, abort: () => new Promise(() => undefined), result: new Promise(() => undefined) };
      },
    },
    cancelTimeoutMs: 20,
  });
  const run = service.create({ agent, task: 'x', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const cancelled = await service.cancel(run.runId);
  assert.equal(cancelled.state, 'interrupted');
  assert.equal(cancelled.cleanup, 'unknown');
});

test('parallel background runs keep independent results', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend, maxConcurrent: 2 });
  const runs = service.createMany([
    { agent, task: 'a', mode: 'background', cwd: '/tmp' },
    { agent, task: 'b', mode: 'background', cwd: '/tmp' },
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  fake.handles[0]?.finish({ output: 'A' });
  fake.handles[1]?.finish({ output: 'B' });
  const first = await service.wait(runs[0]?.runId as string);
  const second = await service.wait(runs[1]?.runId as string);
  assert.equal(first.output, 'A');
  assert.equal(second.output, 'B');
});

test('cancel handles abort rejection without releasing an unconfirmed slot', async () => {
  let starts = 0;
  const service = new SubagentService({
    backend: {
      async start() {
        starts += 1;
        if (starts === 1) return { steer: async () => undefined, abort: async () => { throw new Error('unreachable'); }, result: new Promise(() => undefined) };
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        setTimeout(() => resolve({ output: 'SECOND' }), 10);
        return { steer: async () => undefined, abort: async () => undefined, result: promise };
      },
    },
    maxConcurrent: 1,
    cancelTimeoutMs: 20,
  });
  const first = service.create({ agent, task: 'first', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const second = service.create({ agent, task: 'second', mode: 'background', cwd: '/tmp' });
  const cancelled = await service.cancel(first.runId);
  assert.equal(cancelled.state, 'interrupted');
  assert.equal(cancelled.cleanup, 'unknown');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(service.get(second.runId)?.state, 'queued');
});

test('a late backend handle cannot revive a cancelled starting run', async () => {
  const gate = Promise.withResolvers<void>();
  let aborts = 0;
  const service = new SubagentService({
    backend: {
      async start() {
        await gate.promise;
        return { steer: async () => undefined, abort: async () => { aborts += 1; }, result: new Promise(() => undefined) };
      },
    },
    cancelTimeoutMs: 10,
  });
  const run = service.create({ agent, task: 'slow start', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const accepted = await service.cancel(run.runId);
  assert.equal(accepted.state, 'cancelling');
  const cancelled = await service.wait(run.runId);
  assert.equal(cancelled.state, 'interrupted');
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(service.get(run.runId)?.state, 'interrupted');
  assert.equal(aborts, 1);
});

test('listFor isolates session owners and branches', () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp', sessionId: 's1', branchId: 'b1' });
  service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp', sessionId: 's2', branchId: 'b2' });
  service.create({ agent, task: 'c', mode: 'background', cwd: '/tmp', sessionId: 's1', branchId: 'b3' });
  assert.deepEqual(service.listFor('s1', 'b1').map((run) => run.task), ['a']);
  assert.deepEqual(service.listFor('s2', 'b2').map((run) => run.task), ['b']);
});

test('confirmCleanup rolls back when persistence fails', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({
    backend: fake.backend,
    onPersist: (run) => { if (run.cleanup === 'confirmed') throw new Error('disk full'); },
  });
  const run = service.create({ agent, task: 'x', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/s.jsonl' });
  await service.wait(run.runId);
  assert.throws(() => service.confirmCleanup(run.runId), /persistence failed/);
  assert.equal(service.get(run.runId)?.cleanup, 'unknown');
});

test('branch ancestry keeps runs visible as the leaf advances', () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp', sessionId: 's1', branchId: 'l0' });
  assert.deepEqual(service.listFor('s1', ['root', 'l0', 'l1']).map((run) => run.task), ['a']);
  assert.deepEqual(service.listFor('s1', ['root', 'other']).map((run) => run.task), []);
});

test('reattach applies snapshot and subscribed events', async () => {
  const service = new SubagentService({ backend: controlledBackend().backend });
  let listener: ((event: unknown) => void) | undefined;
  const attached = service.reattach({
    runId: 'remote', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  }, {
    steer: async () => undefined,
    abort: async () => undefined,
    result: new Promise(() => undefined),
    snapshot: { state: 'running', lastTool: 'read' },
    subscribe: (next) => { listener = next; },
  });
  assert.equal(attached, true);
  assert.equal(service.get('remote')?.lastTool, 'read');
  listener?.({ type: 'tool_start', toolName: 'grep' });
  assert.equal(service.get('remote')?.lastTool, 'grep');
});

test('[H6] observation binding is exposed before the run settles', async () => {
  const observed: string[] = [];
  const fake = controlledBackend();
  const service = new SubagentService({
    backend: {
      async start(input) {
        input.onObservation?.({
          sessionPath: '/tmp/subagents/sessions/child.jsonl',
          nativeSessionId: 'native-1',
          startAnchor: 'root',
          coverage: 'exact',
        });
        return fake.backend.start(input);
      },
    },
    onObservation: (run) => observed.push(`${run.attemptId}:${run.observation?.sessionPath ?? 'none'}:${run.revision}`),
  });
  const pending = service.run({ agent, task: 'observe', mode: 'foreground', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const live = fake.handles[0]!;
  assert.equal(live.input.onObservation === undefined, false);
  const during = service.get(live.input.runId);
  assert.equal(during?.observation?.sessionPath, '/tmp/subagents/sessions/child.jsonl');
  assert.equal(during?.observation?.startAnchor, 'root');
  assert.ok((during?.revision ?? 0) > 1);
  assert.equal(observed.length, 1);
  live.finish({ output: 'ok', usage: { completeness: 'partial' } });
  await pending;
  assert.equal(service.get(live.input.runId)?.observation?.sessionPath, '/tmp/subagents/sessions/child.jsonl');
});

test('[P1-01] create settles the job when the registration callback throws', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const run = service.create({ agent, task: 'x', mode: 'background', cwd: '/tmp' }, () => { throw new Error('ui sink failed'); });
  assert.equal(run.state, 'failed');
  assert.match(run.error ?? '', /registration failed: ui sink failed/);
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'failed');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.starts.length, 0);
  // 后续任务不被悬挂记录阻塞
  const next = service.create({ agent, task: 'next', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.starts.length, 1);
  fake.handles[0]?.finish({ output: 'ok' });
  await service.wait(next.runId);
});

function stubCapacity(reserve: () => unknown): GlobalCapacity {
  return {
    reserve,
    verify: () => true,
    releaseAsync: async () => true,
    markUnknownAsync: async () => true,
  } as unknown as GlobalCapacity;
}

test('[P1-02] a briefly held runtime lock keeps the job queued instead of failing it', async () => {
  const fake = controlledBackend();
  let held = 1;
  let calls = 0;
  const capacity = stubCapacity(() => {
    calls += 1;
    if (held > 0) {
      held -= 1;
      throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
    }
    return { slot: 0, token: `token-${calls}`, ref: { runId: 'r', attemptId: 'a' }, state: 'reserved', pid: process.pid, start: null, createdAt: 1, updatedAt: 1 };
  });
  const service = new SubagentService({ backend: fake.backend, capacity, maxConcurrent: 2 });
  const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.get(first.runId)?.state, 'queued');
  assert.equal(fake.starts.length, 0);
  // 后续入口触发重试，锁释放后原任务应启动
  service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(fake.starts.length >= 1);
  assert.ok(fake.starts.some((start) => start.runId === first.runId));
});

test('[P1-02] a capacity I/O failure fails the job explicitly with a diagnosable code', async () => {
  const fake = controlledBackend();
  let calls = 0;
  const capacity = stubCapacity(() => {
    calls += 1;
    if (calls === 1) {
      const error = new Error('EACCES: permission denied, open slot') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    }
    return { slot: 0, token: `token-${calls}`, ref: { runId: 'r', attemptId: 'a' }, state: 'reserved', pid: process.pid, start: null, createdAt: 1, updatedAt: 1 };
  });
  const service = new SubagentService({ backend: fake.backend, capacity, maxConcurrent: 2 });
  const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  const second = service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  await new Promise((resolve) => setImmediate(resolve));
  const settled = await service.wait(first.runId);
  assert.equal(settled.state, 'failed');
  assert.match(settled.error ?? '', /^CAPACITY_FAILED: .*EACCES/);
  // 队首已被移除：第二个任务继续推进
  assert.equal(fake.starts.length, 1);
  assert.ok(['starting', 'running'].includes(service.get(second.runId)?.state ?? ''));
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function capacityStub(overrides: Partial<Record<'reserve' | 'verify' | 'releaseAsync' | 'markUnknownAsync', (...args: never[]) => unknown>> = {}): GlobalCapacity {
  const base = {
    reserve: () => ({ slot: 0, token: `token-${Math.random()}`, ref: { runId: 'r', attemptId: 'a' }, state: 'reserved', pid: process.pid, start: null, createdAt: 1, updatedAt: 1 }),
    verify: () => true,
    releaseAsync: async () => true,
    markUnknownAsync: async () => true,
  };
  return { ...base, ...overrides } as unknown as GlobalCapacity;
}

test('[P1-05] a fence lock contention retries and still starts the job', async () => {
  const fake = controlledBackend();
  let verifyCalls = 0;
  const service = new SubagentService({
    backend: fake.backend,
    capacity: capacityStub({
      verify: () => {
        verifyCalls += 1;
        if (verifyCalls < 3) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
        return true;
      },
    }),
  });
  const run = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  await waitFor(() => verifyCalls >= 3);
  await waitFor(() => fake.handles.length === 1);
  fake.handles[0]?.finish({ output: 'ok' });
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'succeeded');
});

test('[P1-05] a fence I/O failure settles failed, leaves no unhandled rejection and releases the unused slot', async () => {
  const fake = controlledBackend();
  const calls = { release: 0, unknown: 0 };
  let verifyCalls = 0;
  await assert.doesNotReject(async () => {
    const service = new SubagentService({
      backend: fake.backend,
      capacity: capacityStub({
        verify: () => {
          verifyCalls += 1;
          if (verifyCalls === 1) {
            const error = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
            error.code = 'EACCES';
            throw error;
          }
          return true;
        },
        releaseAsync: async () => { calls.release += 1; return true; },
        markUnknownAsync: async () => { calls.unknown += 1; return true; },
      }),
    });
    const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
    const second = service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
    const settled = await service.wait(first.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /^SLOT_FENCE_LOST: .*EACCES/);
    await waitFor(() => calls.release >= 1, 2000);
    assert.equal(calls.unknown, 0, 'never-started job must not mark the slot unknown');
    // 后续任务不受影响
    await waitFor(() => fake.handles.length === 1);
    assert.ok(fake.starts.some((start) => start.runId === second.runId));
    fake.handles[0]?.finish({ output: 'ok' });
    assert.equal((await service.wait(second.runId)).state, 'succeeded');
  });
  assert.equal(fake.starts.some((start) => start.task === 'a'), false, 'backend must not start the failed job');
});

test('[P2] sustained runtime lock contention is diagnosable and retries on the timer', async () => {
  const fake = controlledBackend();
  let reserveCalls = 0;
  let locked = true;
  const service = new SubagentService({
    backend: fake.backend,
    capacity: capacityStub({
      reserve: () => {
        reserveCalls += 1;
        if (locked) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
        return { slot: 0, token: `token-${reserveCalls}`, ref: { runId: 'r', attemptId: 'a' }, state: 'reserved', pid: process.pid, start: null, createdAt: 1, updatedAt: 1 };
      },
    }),
  });
  const run = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  await waitFor(() => reserveCalls >= 2);
  assert.equal(fake.starts.length, 0);
  const diagnostics = service.capacityDiagnostics();
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.runId, run.runId);
  assert.ok((diagnostics[0]?.attempts ?? 0) >= 2);
  assert.equal(diagnostics[0]?.code, 'LOCK_HELD');
  assert.match(diagnostics[0]?.recovery ?? '', /retry/);

  locked = false;
  await waitFor(() => fake.starts.length === 1);
  await waitFor(() => service.capacityDiagnostics().length === 0);
  fake.handles[0]?.finish({ output: 'ok' });
  assert.equal((await service.wait(run.runId)).state, 'succeeded');
});

test('[P1-08] cancelling during fence retry never starts the backend', async () => {
  const fake = controlledBackend();
  let locked = true;
  const service = new SubagentService({
    backend: fake.backend,
    capacity: capacityStub({
      verify: () => {
        if (locked) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
        return true;
      },
    }),
  });
  const run = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  const accepted = await service.cancel(run.runId);
  assert.equal(accepted.state, 'cancelling');
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'cancelled');
  assert.equal(fake.starts.length, 0, 'backend must not start after cancel during fence retry');
  locked = false;
  const next = service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.starts.length === 1);
  fake.handles[0]?.finish({ output: 'ok' });
  assert.equal((await service.wait(next.runId)).state, 'succeeded');
});

test('[P1-08] a fence retry timeout settles failed and keeps later tasks runnable', async () => {
  const fake = controlledBackend();
  let locked = true;
  const service = new SubagentService({
    backend: fake.backend,
    capacity: capacityStub({
      verify: () => {
        if (locked) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
        return true;
      },
    }),
  });
  const first = service.create({ agent, task: 'a', mode: 'background', cwd: '/tmp' });
  const settled = await service.wait(first.runId);
  assert.equal(settled.state, 'failed');
  assert.match(settled.error ?? '', /SLOT_FENCE_LOST: runtime lock busy/);
  assert.equal(fake.starts.length, 0);
  locked = false;
  const second = service.create({ agent, task: 'b', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.starts.length === 1);
  fake.handles[0]?.finish({ output: 'ok' });
  assert.equal((await service.wait(second.runId)).state, 'succeeded');
});

test('[DR-05] confirmed cleanup releases capacity after ordinary failures', async () => {
  const fake = controlledBackend();
  const calls = { release: 0, unknown: 0 };
  const capacity = capacityStub({
    releaseAsync: async () => { calls.release += 1; return true; },
    markUnknownAsync: async () => { calls.unknown += 1; return true; },
  });
  const service = new SubagentService({ backend: fake.backend, capacity });
  for (let index = 0; index < 5; index += 1) {
    const run = service.create({ agent, task: `fail-${index}`, mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === index + 1);
    fake.handles[index]?.finish({ output: '', error: 'structured output does not match schema', cleanup: 'confirmed' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'failed');
    assert.equal(settled.cleanup, 'confirmed');
  }
  assert.equal(calls.release, 5);
  assert.equal(calls.unknown, 0);
  const next = service.create({ agent, task: 'next', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.handles.length === 6);
  fake.handles[5]?.finish({ output: 'ok', cleanup: 'confirmed' });
  assert.equal((await service.wait(next.runId)).state, 'succeeded');
});

test('[DR-05] unproven cleanup keeps the slot unknown and blocks further work', async () => {
  const fake = controlledBackend();
  const calls = { release: 0, unknown: 0 };
  const capacity = capacityStub({
    releaseAsync: async () => { calls.release += 1; return true; },
    markUnknownAsync: async () => { calls.unknown += 1; return true; },
  });
  const service = new SubagentService({ backend: fake.backend, capacity, maxConcurrent: 1 });
  const run = service.create({ agent, task: 'unknown', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.handles.length === 1);
  fake.handles[0]?.finish({ error: 'provider error' });
  const settled = await service.wait(run.runId);
  assert.equal(settled.cleanup, 'unknown');
  assert.equal(calls.unknown, 1);
  assert.equal(calls.release, 0);
});

test('[DR-05] startup configuration failure releases the never-used slot', async () => {
  const starts = { count: 0 };
  const backend = {
    async start(): Promise<BackendHandle> {
      starts.count += 1;
      throw Object.assign(new Error('child extension load failed'), { cleanup: 'confirmed' as const });
    },
  };
  const calls = { release: 0, unknown: 0 };
  const service = new SubagentService({
    backend,
    capacity: capacityStub({
      releaseAsync: async () => { calls.release += 1; return true; },
      markUnknownAsync: async () => { calls.unknown += 1; return true; },
    }),
  });
  const run = service.create({ agent, task: 'bad-config', mode: 'background', cwd: '/tmp' });
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'failed');
  assert.equal(settled.cleanup, 'confirmed');
  assert.equal(calls.release, 1);
  assert.equal(calls.unknown, 0);
});

test('[DR-01a] cancel accepted via control receipt then late success settles cancelled', async () => {
  const { promise, resolve } = Promise.withResolvers<BackendResult>();
  const backend = {
    async start(): Promise<BackendHandle> {
      return {
        steer: async () => undefined,
        abort: async () => undefined,
        control: async () => ({ state: 'accepted', reason: 'CONTROL_ACCEPTED' }),
        result: promise,
      };
    },
  };
  const service = new SubagentService({ backend, cancelTimeoutMs: 5000 });
  const run = service.create({ agent, task: 'cancel', mode: 'background', cwd: '/tmp' });
  await waitFor(() => service.get(run.runId)?.state === 'running');
  const receipt = await service.cancelExact({ runId: run.runId, attemptId: run.attemptId }, { commandId: 'cmd-1', onReceipt: () => undefined });
  assert.equal(receipt.state, 'cancelling');
  resolve({ output: 'late-success', cleanup: 'confirmed' });
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'cancelled');
});

test('[DR-01b] late result after interrupt cannot mutate terminal content', async () => {
  const { promise, resolve } = Promise.withResolvers<BackendResult>();
  const backend = {
    async start(): Promise<BackendHandle> {
      return { steer: async () => undefined, abort: async () => undefined, result: promise };
    },
  };
  const service = new SubagentService({ backend, cancelTimeoutMs: 20 });
  const run = service.create({ agent, task: 'timeout', mode: 'background', cwd: '/tmp' });
  await waitFor(() => service.get(run.runId)?.state === 'running');
  const cancelled = await service.cancel(run.runId);
  assert.equal(cancelled.state, 'interrupted');
  resolve({ output: 'late', structured: { late: true }, sessionPath: '/late/session.jsonl', cleanup: 'confirmed' });
  await new Promise((r) => setTimeout(r, 20));
  const final = service.get(run.runId);
  assert.equal(final?.state, 'interrupted');
  assert.equal(final?.output, undefined);
  assert.equal(final?.structured, undefined);
  assert.equal(final?.sessionPath, undefined);
  assert.equal(final?.cleanup, 'confirmed', 'verified late cleanup evidence is recorded monotonically');
});

test('[DR-01c] late remote state/observation cannot regress a terminal snapshot', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  let listener: ((event: unknown) => void) | undefined;
  const { promise, resolve } = Promise.withResolvers<BackendResult>();
  const handle: BackendHandle = {
    steer: async () => undefined,
    abort: async () => undefined,
    result: promise,
    subscribe: (cb) => { listener = cb; },
  };
  service.reattach({
    runId: 'remote', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  }, handle);
  resolve({ output: 'done', cleanup: 'confirmed' });
  const terminal = await service.wait('remote');
  assert.equal(terminal.state, 'succeeded');
  listener?.({ type: 'state', state: 'running' });
  listener?.({ type: 'usage', usage: { output: 99 } });
  const final = service.get('remote');
  assert.equal(final?.state, 'succeeded');
  assert.equal(final?.output, 'done');
  assert.equal(final?.usage.output, undefined);
});

test('[RR-04] modified staged artifact cannot start execution without re-verification', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { createHash } = await import('node:crypto');
  const root = await mkdtemp(path.join(tmpdir(), 'service-rr04-'));
  try {
    const work = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(work, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const source = path.join(work, 'artifact.txt');
    await writeFile(source, 'ORIGINAL\n', 'utf8');
    const digest = createHash('sha256').update('ORIGINAL\n').digest('hex');
    const fake = controlledBackend();
    const service = new SubagentService({ backend: fake.backend, maxConcurrent: 1, agentDir });
    const admitted = service.admitBatch({
      delegationId: 'del-rr04', goal: 'g', mode: 'background', requestId: 'req-rr04', requestDigest: 'dig-rr04',
      owner: { sessionId: 'session-1' },
      items: [
        { agent, task: 'blocker', mode: 'background', cwd: work },
        { agent, task: 'consumer', mode: 'background', cwd: work, inputs: [{ path: source, sha256: digest }] },
      ],
    });
    while (fake.handles.length < 1) await new Promise((r) => setTimeout(r, 5));
    const consumer = admitted.runs[1]!;
    const staged = service.get(consumer.runId)?.inputPaths?.[0];
    assert.ok(staged, 'consumer must have a staged input path');
    await writeFile(staged, 'TAMPERED\n', 'utf8');
    fake.handles[0]?.finish({ output: 'blocker done', cleanup: 'confirmed' });
    const settled = await service.wait(consumer.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /INPUT_TAMPERED/);
    assert.equal(fake.handles.length, 1, 'tampered input must fail before backend.start');
    await service.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-06] late verified cleanup settles resources without mutating terminal snapshot metadata', async () => {
  const { promise, resolve } = Promise.withResolvers<BackendResult>();
  let toolCallback: BackendInput['onTool'];
  const backend = {
    async start(input: BackendInput): Promise<BackendHandle> {
      toolCallback = input.onTool;
      return { steer: async () => undefined, abort: async () => undefined, result: promise };
    },
  };
  const calls = { release: 0, unknown: 0 };
  const service = new SubagentService({
    backend,
    cancelTimeoutMs: 20,
    capacity: capacityStub({
      releaseAsync: async () => { calls.release += 1; return true; },
      markUnknownAsync: async () => { calls.unknown += 1; return true; },
    }),
  });
  const run = service.create({ agent, task: 'timeout', mode: 'background', cwd: '/tmp' });
  await waitFor(() => service.get(run.runId)?.state === 'running');
  await service.cancel(run.runId);
  await waitFor(() => service.get(run.runId)?.state === 'interrupted');
  assert.equal(service.get(run.runId)?.cleanup, 'unknown');
  const before = service.get(run.runId);
  assert.equal(before?.lastTool, undefined);
  toolCallback?.('late-read', 'start');
  assert.equal(service.get(run.runId)?.lastTool, undefined, 'late tool events must not mutate a terminal snapshot');
  assert.equal(service.get(run.runId)?.revision, before?.revision, 'late tool events must not bump terminal revision');
  resolve({ output: 'late success', structured: { late: true }, cleanup: 'confirmed' });
  await waitFor(() => service.get(run.runId)?.cleanup === 'confirmed');
  const final = service.get(run.runId);
  assert.equal(final?.state, 'interrupted');
  assert.equal(final?.output, undefined);
  assert.equal(final?.structured, undefined);
  assert.equal(final?.lastTool, undefined);
  assert.equal(calls.release, 1, 'late verified cleanup must release the slot');
});

test('[RR-02b] cancelling a never-started queued task settles with confirmed cleanup', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend, maxConcurrent: 1 });
  const running = service.create({ agent, task: 'blocker', mode: 'background', cwd: '/tmp' });
  const queued = service.create({ agent, task: 'queued', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.handles.length === 1);
  const cancelled = await service.cancel(queued.runId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.startedAt, undefined);
  assert.equal(cancelled.cleanup, 'confirmed', 'never-started cancel must not require manual cleanup reconciliation');
  fake.handles[0]?.finish({ output: 'ok', cleanup: 'confirmed' });
  await service.wait(running.runId);
  await service.dispose();
});

test('[RR-02c] late start handle after cancel timeout still settles verified cleanup', async () => {
  const { promise: startPromise, resolve: resolveStart } = Promise.withResolvers<BackendHandle>();
  const { promise: resultPromise, resolve: resolveResult } = Promise.withResolvers<BackendResult>();
  let aborts = 0;
  const backend = {
    async start(): Promise<BackendHandle> {
      return startPromise;
    },
  };
  const calls = { release: 0, unknown: 0 };
  const service = new SubagentService({
    backend,
    cancelTimeoutMs: 20,
    capacity: capacityStub({
      releaseAsync: async () => { calls.release += 1; return true; },
      markUnknownAsync: async () => { calls.unknown += 1; return true; },
    }),
  });
  const run = service.create({ agent, task: 'start-late', mode: 'background', cwd: '/tmp' });
  await waitFor(() => service.get(run.runId)?.startedAt !== undefined);
  await service.cancel(run.runId);
  await waitFor(() => service.get(run.runId)?.state === 'interrupted');
  assert.equal(service.get(run.runId)?.cleanup, 'unknown');
  resolveStart({
    steer: async () => undefined,
    abort: async () => { aborts += 1; },
    result: resultPromise,
  });
  await waitFor(() => aborts === 1);
  resolveResult({ output: 'late output', cleanup: 'confirmed' });
  await waitFor(() => service.get(run.runId)?.cleanup === 'confirmed');
  await waitFor(() => calls.release === 1);
  const final = service.get(run.runId);
  assert.equal(final?.state, 'interrupted');
  assert.equal(final?.output, undefined);
  assert.equal(final?.cleanup, 'confirmed');
  assert.equal(calls.release, 1);
});

test('[RR-10] legacy cancel and control cancel settle provider failure identically', async () => {
  async function settle(useControl: boolean) {
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    const backend = {
      async start(): Promise<BackendHandle> {
        return {
          steer: async () => undefined,
          abort: async () => undefined,
          ...(useControl ? { control: async () => ({ state: 'accepted' as const, reason: 'CONTROL_ACCEPTED' }) } : {}),
          result: promise,
        };
      },
    };
    const service = new SubagentService({ backend, cancelTimeoutMs: 5000 });
    const run = service.create({ agent, task: 'cancel', mode: 'background', cwd: '/tmp' });
    while (service.get(run.runId)?.state !== 'running') await new Promise((r) => setImmediate(r));
    let settled: Promise<AgentRun>;
    if (useControl) {
      const receipt = await service.cancelExact({ runId: run.runId, attemptId: run.attemptId }, { commandId: 'rr10', onReceipt: () => undefined });
      assert.equal(receipt.state, 'cancelling');
      settled = service.wait(run.runId);
    } else {
      settled = service.cancel(run.runId);
      while (service.get(run.runId)?.state !== 'cancelling') await new Promise((r) => setImmediate(r));
    }
    resolve({ error: 'provider failed', output: 'partial', cleanup: 'confirmed' });
    return settled;
  }
  const legacy = await settle(false);
  const control = await settle(true);
  assert.deepEqual(
    { state: legacy.state, error: legacy.error, output: legacy.output, cleanup: legacy.cleanup },
    { state: control.state, error: control.error, output: control.output, cleanup: control.cleanup },
  );
  assert.equal(legacy.state, 'failed');
  assert.equal(legacy.output, 'partial');
});

test('[RR-11] legacy inputPaths without a digest manifest fail closed before execution', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({ backend: fake.backend });
  const run = service.create({ agent, task: 'legacy-input', mode: 'background', cwd: '/tmp', inputPaths: ['/tmp/legacy-input.txt'] });
  const settled = await service.wait(run.runId);
  assert.equal(settled.state, 'failed');
  assert.match(settled.error ?? '', /INPUT_TAMPERED/);
  assert.equal(fake.starts.length, 0);
});

test('[RR-12] terminal restore reconciles claimed capacity slot after controller restart', async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-rr12-'));
  try {
    const capacity = new GlobalCapacity(dir, 1);
    const ref = { runId: 'restored-run', attemptId: 'restored-attempt' };
    const held = capacity.reserve(ref);
    assert.ok(held);
    assert.equal(capacity.claim(ref, held.token, { pid: 999999, start: 'dead-controller' }), true);
    const leaseFile = path.join(dir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId, 'lease', 'controller.json');
    await mkdir(path.dirname(leaseFile), { recursive: true });
    await writeFile(leaseFile, JSON.stringify({ leaseId: 'lease-rr12', epoch: 1, sessionId: 's', nonce: 'n' }));
    const service = new SubagentService({ backend: { async start() { throw new Error('must not restart'); } }, capacity, agentDir: dir });
    service.restore([{
      runId: ref.runId, attemptId: ref.attemptId, agentId: 'worker', task: 'x', mode: 'background', state: 'succeeded',
      cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 4,
      reservation: { slot: held.slot, token: held.token }, endedAt: 2,
    }]);
    while (capacity.list().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(capacity.list().length, 0, 'confirmed terminal restore must release its claimed slot');
    assert.equal(existsSync(leaseFile), false, 'confirmed terminal restore must release the stale controller lease');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R06] service publishes the authoritative cancelled snapshot when another store won the race', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-r06-'));
  try {
    const storeA = new RunStore(dir);
    const storeB = new RunStore(dir);
    const fake = controlledBackend();
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      onBeforeStart: (run) => storeA.save(run, { index: false }),
      onPersist: (run) => storeA.save(run),
    });
    const run = service.create({ agent, task: 'race', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    const live = service.get(run.runId);
    assert.ok(live);
    storeB.save({
      ...live, state: 'cancelled', output: undefined, structured: undefined, error: 'cancelled',
      cleanup: 'confirmed', endedAt: Date.now(), revision: live.revision + 5,
    });
    fake.handles[0]?.finish({ output: 'late success', cleanup: 'confirmed' });
    const settled = await service.wait(run.runId);
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    const inspected = service.get(run.runId);
    assert.equal(disk?.state, 'cancelled');
    assert.equal(settled.state, 'cancelled');
    assert.equal(settled.output, undefined);
    assert.equal(inspected?.state, 'cancelled');
    assert.equal(inspected?.output, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[R07b] restored terminal cleanup-confirmed attempt releases its previously unknown capacity slot', async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-r07-'));
  try {
    const ref = { runId: 'r07-run', attemptId: 'r07-attempt' };
    const capacity = new GlobalCapacity(dir, 1);
    const held = capacity.reserve(ref);
    assert.ok(held);
    assert.equal(capacity.claim(ref, held.token, { pid: 999999, start: 'dead-runner' }), true);
    const base = {
      runId: ref.runId, attemptId: ref.attemptId, agentId: 'worker', task: 'x', mode: 'background' as const, state: 'interrupted' as const,
      cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, error: 'cancel timeout',
      usage: { completeness: 'unknown' as const }, cleanup: 'unknown' as const, revision: 5,
      reservation: { slot: held.slot, token: held.token },
    };
    new RunStore(dir).save(base);
    const attemptDir = path.join(dir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId);
    await mkdir(attemptDir, { recursive: true });
    await writeFile(path.join(attemptDir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-r07b' }));
    await writeFile(path.join(attemptDir, 'result.json'), JSON.stringify({
      version: 1, runId: ref.runId, attemptId: ref.attemptId, nonce: 'nonce-r07b', output: 'late output', cleanup: 'confirmed',
    }));
    const run = new RunStore(dir).get(ref.runId, ref.attemptId);
    assert.equal(run?.cleanup, 'confirmed');
    assert.equal(run?.state, 'interrupted');
    assert.equal(run?.output, undefined);
    assert.equal(existsSync(path.join(attemptDir, 'lease', 'controller.json')), false);
    const service = new SubagentService({ backend: { async start() { throw new Error('must not restart'); } }, capacity, agentDir: dir });
    service.restore([run!]);
    while (capacity.list().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(capacity.list().length, 0, 'verified cleanup proof must release the unknown slot');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S03] late success against newer cancelling revision settles as cancelled, never non-terminal', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-s03-'));
  try {
    const storeA = new RunStore(dir);
    const storeB = new RunStore(dir);
    const fake = controlledBackend();
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      onBeforeStart: (run) => storeA.save(run, { index: false }),
      onPersist: (run) => storeA.save(run),
    });
    const run = service.create({ agent, task: 'late', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    const live = service.get(run.runId);
    assert.ok(live);
    storeB.save({ ...live, state: 'cancelling', cleanup: 'pending', revision: live.revision + 10 });
    storeB.save({ ...live, state: 'cancelling', cleanup: 'pending', revision: live.revision + 20 });
    fake.handles[0]?.finish({ output: 'late success', cleanup: 'confirmed' });
    const settled = await service.wait(run.runId);
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(settled.state, 'cancelled');
    assert.equal(settled.output, undefined);
    assert.equal(settled.cleanup, 'confirmed');
    assert.equal(disk?.state, 'cancelled');
    assert.equal(disk?.output, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S03b] a terminal proposal whose authority stays non-terminal is never resolved as settled', async () => {
  const fake = controlledBackend();
  const service = new SubagentService({
    backend: fake.backend,
    onPersist: (run) => ({ ...run, state: 'running', cleanup: 'pending', endedAt: undefined, revision: run.revision }),
  });
  const run = service.create({ agent, task: 'pending', mode: 'background', cwd: '/tmp' });
  await waitFor(() => fake.handles.length === 1);
  fake.handles[0]?.finish({ output: 'late', cleanup: 'confirmed' });
  await assert.rejects(() => service.wait(run.runId), /PERSISTENCE_PENDING: terminal outcome was reduced to authoritative state running/);
  assert.equal(service.get(run.runId)?.state, 'running');
});

test('[S05] restored terminal capacity release retries transient lock failures and is idempotent', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-s05-'));
  try {
    const ref = { runId: 's05-run', attemptId: 's05-attempt' };
    const capacity = new GlobalCapacity(dir, 1);
    const held = capacity.reserve(ref);
    assert.ok(held);
    assert.equal(capacity.claim(ref, held.token, { pid: 999999, start: 'dead-controller' }), true);
    const original = capacity.releaseAsync.bind(capacity);
    let calls = 0;
    capacity.releaseAsync = async (target, token, options) => {
      calls += 1;
      if (calls <= 4) throw Object.assign(new Error('runtime lock is held by another process'), { code: 'LOCK_HELD' });
      return original(target, token, options);
    };
    const service = new SubagentService({ backend: { async start() { throw new Error('must not restart'); } }, capacity, agentDir: dir });
    const run = {
      runId: ref.runId, attemptId: ref.attemptId, agentId: 'worker', task: 'x', mode: 'background' as const, state: 'cancelled' as const,
      cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, error: 'cancelled',
      usage: { completeness: 'complete' as const }, cleanup: 'confirmed' as const, revision: 4,
      reservation: { slot: held.slot, token: held.token },
    };
    service.restore([run]);
    while (service.restoredCleanupDiagnostics().length === 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(capacity.list().length, 1, 'bounded retry exhaustion keeps the slot for a later restore');
    service.restore([run]);
    while (capacity.list().length > 0 || service.restoredCleanupDiagnostics().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls >= 5, 'second restore must retry reconciliation');
    assert.deepEqual(service.restoredCleanupDiagnostics(), []);
    const callsAfterRelease = calls;
    service.restore([run]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, callsAfterRelease, 'already released slot must not be released again');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S05b] restored terminal cleanup never releases a capacity slot owned by another token', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-s05b-'));
  try {
    const ref = { runId: 's05b-run', attemptId: 's05b-attempt' };
    const capacity = new GlobalCapacity(dir, 1);
    const held = capacity.reserve(ref);
    assert.ok(held);
    assert.equal(capacity.claim(ref, held.token, { pid: 999999, start: 'other-owner' }), true);
    const service = new SubagentService({ backend: { async start() { throw new Error('must not restart'); } }, capacity, agentDir: dir });
    service.restore([{
      runId: ref.runId, attemptId: ref.attemptId, agentId: 'worker', task: 'x', mode: 'background', state: 'cancelled',
      cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, error: 'cancelled',
      usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 4,
      reservation: { slot: held.slot, token: 'foreign-token' },
    }]);
    await new Promise((r) => setTimeout(r, 20));
    const slots = capacity.list();
    assert.equal(slots.length, 1);
    assert.equal(slots[0]?.token, held.token);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T05] a real runtime lock holder delays terminal publication until authority commits', async () => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-t05-'));
  const lockModule = fileURLToPath(new URL('../../src/runtime/lock.ts', import.meta.url));
  const childScript = `import { withRuntimeLockRetry } from ${JSON.stringify(lockModule)};\nimport { readFileSync } from 'node:fs';\nwithRuntimeLockRetry(process.argv[1], () => { process.stdout.write('LOCKED\\n'); readFileSync(0); });\n`;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const store = new RunStore(dir);
    const fake = controlledBackend();
    let attempts = 0;
    let firstFailure: (() => void) | undefined;
    const failedOnce = new Promise<void>((resolve) => { firstFailure = resolve; });
    let settledCalls = 0;
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onUpdate: (run) => { store.save(run); },
      onPersist: (run) => {
        attempts += 1;
        try { return store.save(run); }
        catch (error) { firstFailure?.(); throw error; }
      },
      onSettled: () => { settledCalls += 1; },
    });
    const run = service.create({ agent, task: 'lock', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    child = spawn(process.execPath, ['--input-type=module', '-e', childScript, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child?.stdout?.on('data', (chunk: Buffer) => { if (chunk.toString().includes('LOCKED')) resolve(); });
      child?.on('error', reject);
    });
    let waitSettled = false;
    const waitPromise = service.wait(run.runId).then((value) => { waitSettled = true; return value; }, (error) => { waitSettled = true; throw error; });
    fake.handles[0]?.finish({ output: 'T05_OK', cleanup: 'confirmed' });
    await failedOnce;
    await new Promise((r) => setImmediate(r));
    assert.equal(waitSettled, false, 'wait must not resolve while the terminal commit is unpersisted');
    assert.equal(settledCalls, 0);
    assert.equal(new RunStore(dir).get(run.runId, run.attemptId)?.state, 'running');
    child.stdin?.end();
    await new Promise<void>((resolve) => child?.on('exit', () => resolve()));
    child = undefined;
    const settled = await waitPromise;
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.output, 'T05_OK');
    assert.equal(settled.cleanup, 'confirmed');
    assert.equal(settledCalls, 1);
    assert.ok(attempts >= 2);
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(disk?.state, 'succeeded');
    assert.equal(disk?.output, 'T05_OK');
  } finally {
    if (child !== undefined) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T07] subsequent wait observes cleanup evidence upgraded after the first terminal snapshot', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-t07-'));
  try {
    const store = new RunStore(dir);
    const fake = controlledBackend();
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onPersist: (run) => store.save(run),
    });
    const run = service.create({ agent, task: 'cleanup', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    fake.handles[0]?.finish({ error: 'failed', cleanup: 'unknown' });
    const first = await service.wait(run.runId);
    assert.equal(first.cleanup, 'unknown');
    const confirmed = service.confirmCleanup(run.runId);
    assert.equal(confirmed.cleanup, 'confirmed');
    const second = await service.wait(run.runId);
    assert.equal(second.cleanup, 'confirmed');
    assert.equal(service.get(run.runId)?.cleanup, 'confirmed');
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(disk?.cleanup, 'confirmed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T02] live workspace claim release retries transient lock failure and clears diagnostics', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
  const root = await mkdtemp(path.join(tmpdir(), 'service-t02-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 't02@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'T02'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    const opened = workspaces.open({ operationId: 't02-open', ownerRef: 's1', baseOid });
    const ref = { workspaceId: opened.record.workspaceId, generation: opened.record.generation };
    const realRelease = workspaces.releaseAccess.bind(workspaces);
    let releaseCalls = 0;
    workspaces.releaseAccess = (input, options) => {
      releaseCalls += 1;
      if (releaseCalls === 1) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
      return realRelease(input, options);
    };
    const fake = controlledBackend();
    const service = new SubagentService({ backend: fake.backend, agentDir, workspaces });
    const run = service.create({ agent, task: 'write', mode: 'background', cwd: opened.record.canonicalRoot, workspaceRef: ref, access: 'write', sessionId: 's1' });
    await waitFor(() => fake.handles.length === 1);
    fake.handles[0]?.finish({ output: 'T02_OK', cleanup: 'confirmed' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.cleanup, 'confirmed');
    let active = workspaces.inspect(ref, 's1').claims.filter((claim) => claim.state === 'active').length;
    const deadline = Date.now() + 2000;
    while (active > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
      active = workspaces.inspect(ref, 's1').claims.filter((claim) => claim.state === 'active').length;
    }
    assert.equal(active, 0, 'transient release failure must be retried');
    assert.ok(releaseCalls >= 2);
    assert.deepEqual(service.restoredCleanupDiagnostics(), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T06] restored claim failure diagnostic is preserved after capacity release succeeds and cleared on retry', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
  const root = await mkdtemp(path.join(tmpdir(), 'service-t06-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 't06@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'T06'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    const opened = workspaces.open({ operationId: 't06-open', ownerRef: 's1', baseOid });
    const ref = { workspaceId: opened.record.workspaceId, generation: opened.record.generation };
    const runId = 't06-run';
    const attemptId = 't06-attempt';
    const claimed = workspaces.acquireAccess({ operationId: 't06-claim', ref, access: 'write', ownerRef: 's1', controllerGeneration: 1, subjectRef: `${runId}/${attemptId}` });
    const realRecover = workspaces.recoverClaim.bind(workspaces);
    let recoverCalls = 0;
    workspaces.recoverClaim = (input, options) => {
      recoverCalls += 1;
      if (recoverCalls === 1) throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
      return realRecover(input, options);
    };
    const capacity = new GlobalCapacity(agentDir, 1);
    const held = capacity.reserve({ runId, attemptId });
    assert.ok(held);
    const service = new SubagentService({ backend: { async start() { throw new Error('must not restart'); } }, agentDir, capacity, workspaces });
    const run = {
      runId, attemptId, agentId: 'writer', task: 't', mode: 'background' as const, state: 'cancelled' as const,
      cwd: opened.record.canonicalRoot, tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, error: 'cancelled',
      usage: { completeness: 'complete' as const }, cleanup: 'confirmed' as const, revision: 4,
      sessionId: 's1', workspaceRef: ref, workspaceClaimRef: claimed.claim.claimRef,
      reservation: { slot: held.slot, token: held.token },
    };
    service.restore([run]);
    while (capacity.list().length > 0) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(workspaces.inspect(ref, 's1').claims.filter((claim) => claim.state === 'active').length, 1);
    assert.ok(service.restoredCleanupDiagnostics().some((entry) => entry.resource === 'claim'), JSON.stringify(service.restoredCleanupDiagnostics()));
    service.restore([run]);
    while (service.restoredCleanupDiagnostics().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(workspaces.inspect(ref, 's1').claims.filter((claim) => claim.state === 'active').length, 0);
    assert.ok(recoverCalls >= 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[U02] pending terminal keeps late confirmed cleanup and settles only after lock release', async () => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-u02-'));
  const lockModule = fileURLToPath(new URL('../../src/runtime/lock.ts', import.meta.url));
  const childScript = `import { withRuntimeLockRetry } from ${JSON.stringify(lockModule)};\nimport { readFileSync } from 'node:fs';\nwithRuntimeLockRetry(process.argv[1], () => { process.stdout.write('LOCKED\\n'); readFileSync(0); });\n`;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const store = new RunStore(dir);
    const capacity = new GlobalCapacity(dir, 2);
    const otherRef = { runId: 'other-run', attemptId: 'other-attempt' };
    const otherToken = capacity.reserve(otherRef);
    assert.ok(otherToken);
    const fake = controlledBackend();
    let firstFailure: (() => void) | undefined;
    const failedOnce = new Promise<void>((resolve) => { firstFailure = resolve; });
    let settledCalls = 0;
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      capacity,
      cancelTimeoutMs: 20,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onUpdate: (run) => { store.save(run); },
      onPersist: (run) => {
        try { return store.save(run); }
        catch (error) { firstFailure?.(); throw error; }
      },
      onSettled: () => { settledCalls += 1; },
    });
    const run = service.create({ agent, task: 'cancel-pending', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    child = spawn(process.execPath, ['--input-type=module', '-e', childScript, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child?.stdout?.on('data', (chunk: Buffer) => { if (chunk.toString().includes('LOCKED')) resolve(); });
      child?.on('error', reject);
    });
    let waitSettled = false;
    const waitPromise = service.wait(run.runId).then((value) => { waitSettled = true; return value; }, (error) => { waitSettled = true; throw error; });
    const cancelPromise = service.cancel(run.runId).catch(() => undefined);
    await failedOnce;
    await new Promise((r) => setTimeout(r, 40));
    fake.handles[0]?.finish({ output: 'late success', cleanup: 'confirmed' });
    await new Promise((r) => setImmediate(r));
    assert.equal(waitSettled, false);
    assert.equal(settledCalls, 0);
    assert.equal(new RunStore(dir).get(run.runId, run.attemptId)?.state, 'running');
    child.stdin?.end();
    await new Promise<void>((resolve) => child?.on('exit', () => resolve()));
    child = undefined;
    const settled = await waitPromise;
    await cancelPromise;
    assert.notEqual(settled.state, 'succeeded');
    assert.equal(settled.cleanup, 'confirmed');
    assert.equal(settledCalls, 1);
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(disk?.cleanup, 'confirmed');
    assert.notEqual(disk?.state, 'succeeded');
    while (capacity.list().some((slot) => slot.ref.runId === run.runId)) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(capacity.get(otherRef)?.token, otherToken.token);
  } finally {
    if (child !== undefined) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('[U03] transient ENOSPC is retried automatically and settles once without restarting execution', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-u03-'));
  try {
    const store = new RunStore(dir);
    const capacity = new GlobalCapacity(dir, 1);
    const fake = controlledBackend();
    let persistCalls = 0;
    let settledCalls = 0;
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      capacity,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onPersist: (run) => {
        persistCalls += 1;
        if (!run.runId.startsWith('u03') && !run.task.includes('ENOSPC')) return store.save(run);
        // Terminal commit for the U03 attempt fails with transient ENOSPC once; progress writes succeed.
        if (run.state === 'succeeded' && persistCalls >= 2) {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        return store.save(run);
      },
      onSettled: () => { settledCalls += 1; },
    });
    let failOnce = true;
    const service2 = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      capacity,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onUpdate: (run) => { store.save(run); },
      onPersist: (run) => {
        if (run.state === 'succeeded' && failOnce) {
          failOnce = false;
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        return store.save(run);
      },
      onSettled: () => { settledCalls += 1; },
    });
    void service;
    const run = service2.create({ agent, task: 'ENOSPC', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    fake.handles[0]?.finish({ output: 'U03_OK', cleanup: 'confirmed' });
    const settled = await service2.wait(run.runId);
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.output, 'U03_OK');
    assert.equal(settled.cleanup, 'confirmed');
    assert.equal(settledCalls, 1);
    assert.equal(fake.starts.length, 1);
    const disk = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(disk?.state, 'succeeded');
    assert.equal(disk?.output, 'U03_OK');
    while (capacity.list().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(capacity.list().length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[U03b] persistent terminal persistence failure recovers automatically after storage heals without re-execution', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { RunStore } = await import('../../src/storage/run-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'service-u03b-'));
  try {
    const store = new RunStore(dir);
    const capacity = new GlobalCapacity(dir, 1);
    const fake = controlledBackend();
    let broken = true;
    let settledCalls = 0;
    const service = new SubagentService({
      backend: fake.backend,
      agentDir: dir,
      capacity,
      onBeforeStart: (run) => store.save(run, { index: false }),
      onUpdate: (run) => { store.save(run); },
      onPersist: (run) => {
        if (run.state === 'succeeded' && broken) {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        return store.save(run);
      },
      onSettled: () => { settledCalls += 1; },
    });
    const run = service.create({ agent, task: 'ENOSPC persistent', mode: 'background', cwd: '/tmp' });
    await waitFor(() => fake.handles.length === 1);
    fake.handles[0]?.finish({ output: 'RECOVERED', cleanup: 'confirmed' });
    await assert.rejects(() => service.wait(run.runId), /PERSISTENCE_PENDING/u);
    assert.equal(settledCalls, 0);
    assert.equal(fake.starts.length, 1);
    const before = new RunStore(dir).get(run.runId, run.attemptId);
    assert.equal(before?.state, 'running');
    assert.notEqual(before?.state, 'succeeded');
    broken = false;
    await waitFor(() => new RunStore(dir).get(run.runId, run.attemptId)?.state === 'succeeded', 3500);
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.output, 'RECOVERED');
    assert.equal(settled.cleanup, 'confirmed');
    assert.equal(settledCalls, 1);
    assert.equal(fake.starts.length, 1);
    while (capacity.list().length > 0) await new Promise((r) => setTimeout(r, 5));
    assert.equal(capacity.list().length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
