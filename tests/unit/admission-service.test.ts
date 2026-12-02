import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import type { AgentRun, BackendHandle, BackendInput, RunBackend } from '../../src/runtime/subagent-service.ts';
import { SubagentRuntimeError, SubagentService } from '../../src/runtime/subagent-service.ts';

const worker = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nWork.\n', '/agents/worker.md');
const reviewer = parseAgentMarkdown('---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', '/agents/reviewer.md');

interface Deferred {
  input: BackendInput;
  handle: BackendHandle;
  resolve: (output: string) => void;
}

class FakeBackend implements RunBackend {
  readonly starts: BackendInput[] = [];
  readonly deferred: Deferred[] = [];
  autoResolve = true;

  async start(input: BackendInput): Promise<BackendHandle> {
    this.starts.push(input);
    const { promise, resolve } = Promise.withResolvers<{ output: string }>();
    let settle: (output: string) => void = (output) => resolve({ output });
    if (this.autoResolve) settle('done');
    const handle: BackendHandle = {
      steer: async () => undefined,
      abort: async () => undefined,
      result: promise.then((value) => ({ output: value.output, usage: { completeness: 'complete' } })),
    };
    this.deferred.push({ input, handle, resolve: (output: string) => settle(output) });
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
            verdict: 'fail',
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
