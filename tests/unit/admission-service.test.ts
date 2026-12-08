import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { OperationStore } from '../../src/storage/operation-store.ts';
import type { AgentRun, BackendHandle, BackendInput, BackendResult, RunBackend } from '../../src/runtime/subagent-service.ts';
import { SubagentRuntimeError, SubagentService } from '../../src/runtime/subagent-service.ts';

const worker = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nWork.\n', '/agents/worker.md');
const reviewer = parseAgentMarkdown('---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', '/agents/reviewer.md');

interface Deferred {
  input: BackendInput;
  handle: BackendHandle;
  resolve: (output: string, extra?: BackendResult) => void;
}

class FakeBackend implements RunBackend {
  readonly starts: BackendInput[] = [];
  readonly deferred: Deferred[] = [];
  autoResolve = true;

  async start(input: BackendInput): Promise<BackendHandle> {
    this.starts.push(input);
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    let settle: (output: string, extra?: BackendResult) => void = (output, extra) => resolve({ output, ...extra });
    if (this.autoResolve) settle('done');
    const handle: BackendHandle = {
      steer: async () => undefined,
      abort: async () => undefined,
      result: promise.then((value) => ({ usage: { completeness: 'complete' }, ...value })),
    };
    this.deferred.push({ input, handle, resolve: (output: string, extra?: BackendResult) => settle(output, extra) });
    return handle;
  }
}

function request(overrides: Partial<Parameters<SubagentService['admitBatch']>[0]> = {}) {
  return {
    delegationId: 'del-1',
    goal: 'review the change',
    mode: 'foreground' as const,
    requestId: 'req-1',
    requestDigest: 'digest-a',
    owner: { sessionId: 'session-1' },
    items: [
      { agent: worker, task: 'implement', mode: 'foreground' as const, cwd: '/tmp', name: 'Worker' },
      { agent: reviewer, task: 'review', mode: 'foreground' as const, cwd: '/tmp', name: 'Reviewer' },
    ],
    ...overrides,
  };
}

test('[T03] admission commits once and every member is dispatched exactly once', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const service = new SubagentService({ backend, admissions, maxConcurrent: 2 });
    const registered: AgentRun[] = [];
    const result = service.admitBatch(request(), (run) => registered.push(run));
    assert.equal(result.created, true);
    assert.equal(result.runs.length, 2);
    assert.deepEqual(result.admission.members.map((member) => member.agentId), ['worker', 'reviewer']);
    assert.deepEqual(result.admission.members.map((member) => member.name), ['Worker', 'Reviewer']);
    assert.match(result.admission.resolvedDigest ?? '', /^[0-9a-f]{64}$/, 'admission stores the resolved execution snapshot');
    const replay = service.admitBatch(request());
    assert.equal(replay.created, false);
    assert.equal(replay.admission.resolvedDigest, result.admission.resolvedDigest);
    await Promise.all(result.runs.map((run) => service.wait(run.runId)));
    assert.equal(backend.starts.length, 2);
    assert.deepEqual(registered.map((run) => run.state), ['queued', 'queued']);
    const stored = JSON.parse(await readFile(path.join(agentDir, 'subagents', 'runtime', 'admissions', 'del-1.json'), 'utf8')) as { members: Array<{ runId: string }> };
    assert.deepEqual(stored.members.map((member) => member.runId), result.runs.map((run) => run.runId));
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] admission commit failure aborts the batch before any model or tool request', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-fail-'));
  try {
    const backend = new FakeBackend();
    const failing = {
      findByRequest: () => [],
      commit: () => { throw new Error('disk full'); },
    } as unknown as AdmissionStore;
    const service = new SubagentService({ backend, admissions: failing, maxConcurrent: 2 });
    let error: unknown;
    try {
      service.admitBatch(request());
    } catch (caught) {
      error = caught;
    }
    assert.equal(error instanceof SubagentRuntimeError, true);
    assert.equal((error as SubagentRuntimeError).code, 'PERSISTENCE_FAILED');
    assert.equal(backend.starts.length, 0, 'model/tool requests must be zero');
    assert.deepEqual(service.list(), [], 'no job may exist after a failed admission');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] replaying the same request returns the committed admission without redispatch', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-replay-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const service = new SubagentService({ backend, admissions, maxConcurrent: 2 });
    const first = service.admitBatch(request());
    await Promise.all(first.runs.map((run) => service.wait(run.runId)));
    const replay = service.admitBatch(request());
    assert.equal(replay.created, false);
    assert.equal(replay.admission.admissionId, first.admission.admissionId);
    assert.equal(backend.starts.length, 2, 'replay must not start a second execution');
    await service.dispose();
    assert.equal(new AdmissionStore(agentDir).findByRequest('req-1').length, 1, 'replay evidence survives a restart');
  } finally {
    await rm(agentDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('[T03] same admission id with different request content is a persistence conflict', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-conflict-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const service = new SubagentService({ backend, admissions, maxConcurrent: 2 });
    const first = service.admitBatch(request());
    await Promise.all(first.runs.map((run) => service.wait(run.runId)));
    assert.throws(
      () => service.admitBatch(request({ requestId: 'req-2', requestDigest: 'digest-b' })),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'PERSISTENCE_FAILED' && error.causeCode === 'ADMISSION_CONFLICT',
    );
    assert.equal(backend.starts.length, 2);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] a 4-member batch runs two at a time and queues the rest', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-queue-'));
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    const service = new SubagentService({ backend, admissions: new AdmissionStore(agentDir), maxConcurrent: 2, cancelTimeoutMs: 50 });
    const items = [0, 1, 2, 3].map((index) => ({ agent: worker, task: `task-${index}`, mode: 'foreground' as const, cwd: '/tmp', name: `W${index}` }));
    const result = service.admitBatch(request({ delegationId: 'del-4', requestId: 'req-4', items }));
    assert.equal(result.runs.length, 4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(backend.starts.length, 2, 'only capacity-many members start');
    const states = service.list().map((run) => run.state).sort();
    assert.deepEqual(states, ['queued', 'queued', 'running', 'running']);
    backend.deferred[0]?.resolve('done');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backend.starts.length, 3, 'a finished member frees a slot for the next queued member');
    backend.deferred[1]?.resolve('done');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backend.starts.length, 4);
    for (const deferred of backend.deferred) deferred.resolve('done');
    await Promise.all(result.runs.map((run) => service.wait(run.runId)));
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] a member that fails registration is marked failed without starting', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-register-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({ backend, admissions: new AdmissionStore(agentDir), maxConcurrent: 2 });
    const result = service.admitBatch(request(), (run) => {
      if (run.agentId === 'reviewer') throw new Error('no child context');
    });
    await Promise.all(result.runs.map((run) => service.wait(run.runId).catch(() => undefined)));
    assert.equal(backend.starts.length, 1, 'only the registered member may start');
    assert.equal(backend.starts[0]?.agent.id, 'worker');
    const runs = service.list();
    const reviewer = runs.find((run) => run.agentId === 'reviewer');
    assert.equal(reviewer?.state, 'failed');
    assert.match(reviewer?.error ?? '', /registration failed/);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] queue admission counts durable queued records across processes', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-service-maxqueued-'));
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    let durableQueued = 7;
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      maxConcurrent: 1,
      maxQueued: 8,
      queuedCount: () => durableQueued,
    });
    assert.throws(
      () => service.admitBatch(request({ delegationId: 'del-over', requestId: 'req-over', items: [
        { agent: worker, task: 'a', mode: 'foreground' as const, cwd: '/tmp' },
        { agent: worker, task: 'b', mode: 'foreground' as const, cwd: '/tmp' },
      ] })),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'QUEUE_FULL',
    );
    assert.equal(backend.starts.length, 0, 'rejected admission must not dispatch');
    durableQueued = 6;
    const accepted = service.admitBatch(request({ delegationId: 'del-fit', requestId: 'req-fit', items: [
      { agent: worker, task: 'a', mode: 'foreground' as const, cwd: '/tmp' },
      { agent: worker, task: 'b', mode: 'foreground' as const, cwd: '/tmp' },
    ] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(backend.starts.length, 1, 'capacity still limits live executions');
    for (let round = 0; round < 5; round += 1) {
      for (const deferred of backend.deferred) deferred.resolve('done');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await Promise.all(accepted.runs.map((run) => service.wait(run.runId).catch(() => undefined)));
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T58] review verdicts are recorded without changing the execution state', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-verdict-'));
  try {
    class VerdictBackend extends FakeBackend {
      override async start(input: BackendInput): Promise<BackendHandle> {
        const handle = await super.start(input);
        return {
          ...handle,
          result: Promise.resolve({
            output: '{"verdict":"fail","summary":"needs work","findings":[]}',
            structured: { verdict: 'fail', summary: 'needs work', findings: [] },
            usage: { completeness: 'complete', modelRequests: 1 },
          }),
        };
      }
    }
    const backend = new VerdictBackend();
    const service = new SubagentService({ backend, admissions: new AdmissionStore(agentDir), maxConcurrent: 2 });
    const run = service.create({ agent: reviewer, task: 'review', mode: 'foreground', cwd: '/tmp' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'succeeded', 'business verdict must not change execution state');
    assert.equal(settled.verdict, 'fail');
    assert.deepEqual(settled.structured, { verdict: 'fail', summary: 'needs work', findings: [] });
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T08] finishing a run under lock contention releases the slot without crashing', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-release-lock-'));
  const { withRuntimeLock } = await import('../../src/runtime/lock.ts');
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { spawn } = await import('node:child_process');
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    const capacity = new GlobalCapacity(agentDir, 2);
    const service = new SubagentService({ backend, capacity, maxConcurrent: 1, cancelTimeoutMs: 50 });
    const run = service.create({ agent: worker, task: 'x', mode: 'foreground', cwd: '/tmp' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // 另一个进程持有 runtime lock，模拟 release 时的正常竞争。
    const holder = spawn(process.execPath, ['-e', `
const { withRuntimeLock } = await import(${JSON.stringify(path.resolve('src/runtime/lock.ts'))});
withRuntimeLock(${JSON.stringify(agentDir)}, () => {
  process.stdout.write('HELD\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
});
`], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve) => holder.stdout?.once('data', () => resolve()));
    backend.deferred[0]?.resolve('done');
    const settled = await service.wait(run.runId).catch(() => undefined);
    assert.equal(settled?.state, 'succeeded');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(capacity.get({ runId: run.runId, attemptId: run.attemptId }), undefined, 'slot must be released after contention clears');
    await service.dispose();
    holder.kill('SIGKILL');
    void withRuntimeLock;
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T08] confirming cleanup releases a retained unknown slot and unblocks the queue', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-confirm-release-'));
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
    const capacity = new GlobalCapacity(agentDir, 1);
    const service = new SubagentService({ backend, capacity, maxConcurrent: 1, cancelTimeoutMs: 50 });
    const first = service.create({ agent: worker, task: 'first', mode: 'foreground', cwd: '/tmp' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    backend.deferred[0]?.resolve('failed', { error: 'failed' });
    const settled = await service.wait(first.runId);
    assert.equal(settled.state, 'failed');
    assert.equal(settled.cleanup, 'unknown');
    const retained = capacity.get({ runId: first.runId, attemptId: first.attemptId });
    assert.equal(retained?.state, 'unknown', 'a failed run keeps its slot as unknown');
    const second = service.create({ agent: worker, task: 'second', mode: 'foreground', cwd: '/tmp' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(backend.starts.length, 1, 'the retained slot must block the queue');
    const pending = service.wait(second.runId);
    service.confirmCleanup(first.runId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(capacity.get({ runId: first.runId, attemptId: first.attemptId }), undefined, 'confirmCleanup releases the retained slot');
    backend.deferred[1]?.resolve('done', { output: 'done' });
    const settledSecond = await pending;
    assert.equal(settledSecond.state, 'succeeded');
    service.confirmCleanup(first.runId);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] a pre-start persistence failure aborts the run before any backend start', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-persist-fail-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      maxConcurrent: 2,
      onBeforeStart: () => { throw new Error('disk full'); },
    });
    const run = service.create({ agent: worker, task: 'x', mode: 'foreground', cwd: '/tmp' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /PERSISTENCE_FAILED: disk full/);
    assert.equal(backend.starts.length, 0, 'no model or tool request may be issued after a failed pre-start persist');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] a replayed admission rebuilds missing members as unavailable without redispatch', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-rebuild-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const first = new SubagentService({ backend, admissions, maxConcurrent: 2 });
    const created = first.admitBatch(request());
    await Promise.all(created.runs.map((run) => first.wait(run.runId)));
    await first.dispose();
    const restarted = new SubagentService({ backend, admissions, maxConcurrent: 2 });
    const replay = restarted.admitBatch(request());
    assert.equal(replay.created, false);
    assert.equal(replay.runs.length, 2, 'missing members must not disappear');
    assert.equal(replay.runs.every((run) => run.availability === 'unknown'), true);
    assert.equal(backend.starts.length, 2, 'replay must not start another execution');
    const replays = replay.runs.map((run) => run.error ?? '');
    assert.equal(replays.every((error) => /not re-dispatched/.test(error)), true);
    await restarted.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] admission-only members are restored as queryable unavailable runs', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-restore-'));
  try {
    const admissions = new AdmissionStore(agentDir);
    const stored = admissions.commit({
      version: 1, admissionId: 'adm-restore', requestId: 'req-restore', requestDigest: 'd', delegationId: 'del-restore',
      goal: 'g', mode: 'foreground', owner: { sessionId: 's1' }, createdAt: 1,
      members: [{ index: 0, agentId: 'worker', runId: 'run-lost', initialAttemptId: 'attempt-lost', task: 't', cwd: '/tmp', tools: ['read'] }],
    }).record;
    const service = new SubagentService({ backend: new FakeBackend(), admissions, maxConcurrent: 1 });
    const restored = service.restoreAdmissionMembers([stored], () => undefined);
    assert.equal(restored.length, 1);
    assert.equal(restored[0]?.availability, 'unknown');
    assert.equal(service.get('run-lost')?.state, 'interrupted', 'restored member must be queryable');
    const waited = await service.wait('run-lost');
    assert.equal(waited.state, 'interrupted');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T66] restored admission members keep owner and branch', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-restore-owner-'));
  try {
    const admissions = new AdmissionStore(agentDir);
    const stored = admissions.commit({
      version: 1, admissionId: 'adm-owner', requestId: 'req-owner', requestDigest: 'd', delegationId: 'del-owner',
      goal: 'g', mode: 'foreground', owner: { sessionId: 's1', branchId: 'leaf-1' }, createdAt: 1,
      members: [{ index: 0, agentId: 'worker', runId: 'run-owner', initialAttemptId: 'attempt-owner', task: 't', cwd: '/tmp', tools: ['read'] }],
    }).record;
    const service = new SubagentService({ backend: new FakeBackend(), admissions, maxConcurrent: 1 });
    const [restored] = service.restoreAdmissionMembers([stored], () => undefined);
    assert.equal(restored?.sessionId, 's1');
    assert.equal(restored?.branchId, 'leaf-1');
    assert.equal(service.listFor('s1', ['leaf-1']).length, 1, 'restored member must be visible to its owner');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T08] a confirmed cleanup retries the release when the slot was already marked unknown', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-confirm-retry-'));
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
    const { withRuntimeLock } = await import('../../src/runtime/lock.ts');
    const capacity = new GlobalCapacity(agentDir, 1);
    const service = new SubagentService({ backend, capacity, maxConcurrent: 1, cancelTimeoutMs: 50 });
    const first = service.create({ agent: worker, task: 'first', mode: 'foreground', cwd: '/tmp' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    backend.deferred[0]?.resolve('failed', { error: 'failed' });
    await service.wait(first.runId);
    const retained = capacity.get({ runId: first.runId, attemptId: first.attemptId });
    assert.equal(retained?.state, 'unknown');
    // 持锁让确认后的释放首次失败，验证重试仍能真正释放。
    let held = true;
    const timer = setInterval(() => {
      if (!held) return;
      try { withRuntimeLock(agentDir, () => undefined); } catch { /* still held by test below */ }
    }, 50);
    clearInterval(timer);
    const holder = (await import('node:child_process')).spawn(process.execPath, ['-e', `
const { withRuntimeLock } = await import(${JSON.stringify(path.resolve('src/runtime/lock.ts'))});
withRuntimeLock(${JSON.stringify(agentDir)}, () => {
  process.stdout.write('HELD\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
});
`], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve) => holder.stdout?.once('data', () => resolve()));
    service.confirmCleanup(first.runId);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(capacity.get({ runId: first.runId, attemptId: first.attemptId }), undefined, 'retry must release after the lock clears');
    holder.kill('SIGKILL');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T03] resolvedDigest covers resolved instructions and effective model', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-digest-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({ backend, admissions: new AdmissionStore(agentDir), maxConcurrent: 2 });
    const left = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nInstructions A.\n', '/agents/worker-a.md');
    const right = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nInstructions B.\n', '/agents/worker-b.md');
    const admit = (requestId: string, delegationId: string, agent: typeof left, provider: string) => service.admitBatch({
      delegationId, requestId, requestDigest: `digest-${requestId}`, goal: 'g', mode: 'foreground',
      items: [{
        agent, task: 't', mode: 'foreground', cwd: '/tmp',
        resolvedModel: { provider, id: 'm' }, resolvedThinking: 'low',
      }],
    });
    const first = admit('req-a', 'del-a', left, 'provider-a');
    const second = admit('req-b', 'del-b', right, 'provider-b');
    assert.notEqual(first.admission.resolvedDigest, second.admission.resolvedDigest, 'resolved content and model must change the snapshot');
    await Promise.all([...first.runs, ...second.runs].map((run) => service.wait(run.runId).catch(() => undefined)));
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});


test('[H1-02] operation receipt survives restart and replays original member refs without starts', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-operation-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const operations = new OperationStore(agentDir);
    const service = new SubagentService({ backend, admissions, operations, maxConcurrent: 2 });
    const first = service.admitBatch(request({ operationId: 'op-1' }));
    await Promise.all(first.runs.map((run) => service.wait(run.runId)));
    const committed = operations.get('session-1', 'op-1');
    assert.equal(committed?.state, 'committed');
    assert.deepEqual(
      committed?.state === 'committed' ? committed.receipt.members.map((member) => `${member.runId}/${member.attemptId}`) : [],
      first.admission.members.map((member) => `${member.runId}/${member.initialAttemptId}`),
    );
    await service.dispose();

    const restartedBackend = new FakeBackend();
    const restarted = new SubagentService({
      backend: restartedBackend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      maxConcurrent: 2,
    });
    const replay = restarted.admitBatch(request({ operationId: 'op-1' }));
    assert.equal(replay.created, false);
    assert.deepEqual(replay.runs.map((run) => run.runId), first.runs.map((run) => run.runId));
    assert.deepEqual(replay.runs.map((run) => run.attemptId), first.runs.map((run) => run.attemptId));
    assert.equal(restartedBackend.starts.length, 0, 'restart replay must not start a second execution');
    await restarted.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[H1-02] same operation with a different digest is rejected before any start', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-operation-conflict-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      maxConcurrent: 2,
    });
    const first = service.admitBatch(request({ operationId: 'op-1' }));
    await Promise.all(first.runs.map((run) => service.wait(run.runId)));
    const starts = backend.starts.length;
    assert.throws(
      () => service.admitBatch(request({ operationId: 'op-1', requestDigest: 'digest-b' })),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'PERSISTENCE_FAILED' && error.causeCode === 'OPERATION_CONFLICT',
    );
    assert.equal(backend.starts.length, starts);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[H1-02] prepared intent without admission is safely retried and committed once', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-operation-prepared-'));
  try {
    const failing = {
      findByRequest: () => [],
      commit: () => { throw new Error('disk full'); },
    } as unknown as AdmissionStore;
    const operations = new OperationStore(agentDir);
    const backend = new FakeBackend();
    const service = new SubagentService({ backend, admissions: failing, operations, maxConcurrent: 2 });
    assert.throws(() => service.admitBatch(request({ operationId: 'op-1' })), SubagentRuntimeError);
    assert.equal(backend.starts.length, 0);
    await service.dispose();

    const retried = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      maxConcurrent: 2,
    });
    const accepted = retried.admitBatch(request({ operationId: 'op-1' }));
    assert.equal(accepted.created, true);
    await Promise.all(accepted.runs.map((run) => retried.wait(run.runId)));
    assert.equal(backend.starts.length, 2, 'retry starts each member exactly once');
    assert.equal(new OperationStore(agentDir).get('session-1', 'op-1')?.state, 'committed');
    await retried.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});


test('[H1-02] lost slot fence blocks backend start', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-fence-'));
  try {
    const backend = new FakeBackend();
    const capacity = {
      reserve: (ref: { runId: string; attemptId: string }) => ({ ...ref, token: 'token-1', slot: 1, state: 'reserved', pid: process.pid, start: null, createdAt: 1, updatedAt: 1, version: 1 }),
      verify: () => false,
      releaseAsync: async () => true,
    } as never;
    const service = new SubagentService({ backend, capacity, maxConcurrent: 2 });
    const accepted = service.admitBatch(request({ items: [request().items[0] as never] }));
    const run = await service.wait(accepted.runs[0]?.runId as string);
    assert.equal(run.state, 'failed');
    assert.match(run.error ?? '', /SLOT_FENCE_LOST/);
    assert.equal(backend.starts.length, 0);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});


test('[H1-02] replay returns original refs even when the effective config changed', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-operation-config-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      maxConcurrent: 2,
    });
    const first = service.admitBatch(request({ operationId: 'op-config' }));
    await Promise.all(first.runs.map((run) => service.wait(run.runId)));
    const starts = backend.starts.length;
    const changed = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nChanged instructions.\n', '/agents/worker.md');
    const replay = service.admitBatch(request({
      operationId: 'op-config',
      items: [
        { agent: changed, task: 'implement', mode: 'foreground' as const, cwd: '/tmp', name: 'Worker' },
        { agent: reviewer, task: 'review', mode: 'foreground' as const, cwd: '/tmp', name: 'Reviewer' },
      ],
    }));
    assert.equal(replay.created, false);
    assert.deepEqual(replay.runs.map((run) => `${run.runId}/${run.attemptId}`), first.runs.map((run) => `${run.runId}/${run.attemptId}`));
    assert.equal(backend.starts.length, starts, 'config change must not re-dispatch a committed operation');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[H1-02] operation prepare failure aborts before admission and start', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-operation-prepare-'));
  try {
    const backend = new FakeBackend();
    const admissions = new AdmissionStore(agentDir);
    const operations = {
      get: () => undefined,
      prepare: () => { throw new Error('disk full'); },
      commit: () => { throw new Error('unreachable'); },
    } as unknown as OperationStore;
    const service = new SubagentService({ backend, admissions, operations, maxConcurrent: 2 });
    assert.throws(
      () => service.admitBatch(request({ operationId: 'op-1' })),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'PERSISTENCE_FAILED',
    );
    assert.equal(backend.starts.length, 0);
    assert.deepEqual(admissions.listAll(), [], 'admission must not commit when prepare failed');
    assert.deepEqual(service.list(), []);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});


test('[H1-04] generic operation results keep structured data without deriving a verdict', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-generic-'));
  try {
    const backend = new FakeBackend();
    backend.autoResolve = false;
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      maxConcurrent: 2,
    });
    const accepted = service.admitBatch({
      delegationId: 'del-generic',
      goal: 'generic review',
      mode: 'foreground',
      requestId: 'req-generic',
      operationId: 'op-generic',
      ownerRef: 'session-1',
      requestDigest: 'digest-generic',
      owner: { sessionId: 'session-1' },
      items: [{ agent: reviewer, task: 'review', mode: 'foreground' as const, cwd: '/tmp', outputSchema: { type: 'object' } }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    const structured = { verdict: 'fail', summary: 'data', findings: [] };
    backend.deferred[0]?.resolve('', { structured, verdict: 'fail' });
    const settled = await service.wait(accepted.runs[0]?.runId as string);
    assert.equal(settled.state, 'succeeded');
    assert.deepEqual(settled.structured, structured);
    assert.equal(settled.verdict, undefined, 'generic execution must not expose an engineering verdict');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});


test('[H1-04] generic service stages trusted inputs and exposes them to the backend scope', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'admission-inputs-'));
  try {
    const work = path.join(agentDir, 'work');
    await (await import('node:fs/promises')).mkdir(work, { recursive: true });
    const file = path.join(work, 'evidence.txt');
    await (await import('node:fs/promises')).writeFile(file, 'EVIDENCE');
    const backend = new FakeBackend();
    const service = new SubagentService({
      backend,
      admissions: new AdmissionStore(agentDir),
      operations: new OperationStore(agentDir),
      agentDir,
      maxConcurrent: 2,
    });
    const accepted = service.admitBatch(request({
      operationId: 'op-inputs',
      ownerRef: 'session-1',
      inputs: [{ path: file }],
      items: [{ agent: worker, task: 'read', mode: 'foreground' as const, cwd: work }],
    }));
    await new Promise((resolve) => setImmediate(resolve));
    const started = backend.starts[0];
    assert.ok(started);
    assert.equal(started?.inputPaths?.length, 1);
    assert.equal(await (await import('node:fs/promises')).readFile(started?.inputPaths?.[0] as string, 'utf8'), 'EVIDENCE');
    assert.notEqual(started?.inputPaths?.[0], file, 'backend must receive the staged copy, not the live source');
    backend.deferred[0]?.resolve('ok');
    await service.wait(accepted.runs[0]?.runId as string);

    const tampered = await (await import('node:fs/promises')).mkdtemp(path.join(agentDir, 'bad-'));
    const bad = path.join(tampered, 'bad.txt');
    await (await import('node:fs/promises')).writeFile(bad, 'x');
    assert.throws(() => service.admitBatch(request({
      operationId: 'op-bad',
      requestId: 'req-bad',
      requestDigest: 'digest-bad',
      ownerRef: 'session-1',
      inputs: [{ path: bad, sha256: 'a'.repeat(64) }],
      items: [{ agent: worker, task: 'read', mode: 'foreground' as const, cwd: work }],
    })), SubagentRuntimeError);
    assert.equal(backend.starts.length, 1, 'tampered inputs must not start');
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
