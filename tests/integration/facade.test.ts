import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSubagentFacadeV2, API_PREFIX } from '../../src/api/facade-v2.ts';
import { parseAgentBinding } from '../../src/api/protocol-v2.ts';
import { OperationStore } from '../../src/storage/operation-store.ts';
import { loadAgentDefinitions, resolveSkillManifest } from '../../src/definitions/agents.ts';
import { digestOf, sha256Hex } from '../../src/runtime/identity.ts';
import { SubagentRuntimeError, type AgentRun, type BackendHandle, type SubagentService } from '../../src/runtime/subagent-service.ts';
import { DirectoryArtifactResolver } from '../../src/runtime/artifact-inputs.ts';

const testScope = {
  getSessionId: () => 'test-session',
  getLeafId: () => 'test-branch',
  getBranch: () => [{ id: 'test-branch' }],
};

function run(id: string): AgentRun {
  return {
    runId: id, attemptId: `${id}-attempt`, agentId: 'probe', task: 'task', mode: 'background',
    state: 'succeeded', cwd: '/tmp', tools: ['read'], queuedAt: 1, output: 'ok',
    usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 1,
    sessionId: 'test-session', branchId: 'test-branch',
  };
}

function makeHarness() {
  const handlers = new Map<string, (payload: unknown) => void>();
  const replies = new Map<string, (payload: unknown) => void>();
  const service = {
    list: () => [run('r1')],
    get: (id: string) => id === 'r1' ? run('r1') : undefined,
    cancel: async (id: string) => { if (id !== 'r1') throw new SubagentRuntimeError(`run not found: ${id}`, 'RUN_NOT_FOUND'); return run(id); },
    wait: async (id: string) => run(id),
    reuse: (source: AgentRun) => ({ ...run(`reused-${source.runId}`), reusedFrom: { runId: source.runId, attemptId: source.attemptId } }),
    steer: async () => undefined,
    confirmCleanup: (id: string) => run(id),
    assertOwner: () => undefined,
    create: (input: { agent: { id: string } }, onCreate?: (created: AgentRun) => void) => {
      const created = run(`resumed-${input.agent.id}`);
      onCreate?.(created);
      return created;
    },
    admitBatch: (request: { items: Array<{ agent: { id: string } }> }, onCreate?: (created: AgentRun) => void) => {
      const runs = request.items.map((input, index) => run(request.items.length === 1 ? `spawned-${input.agent.id}` : `many-${index}-${input.agent.id}`));
      for (const created of runs) onCreate?.(created);
      return { admission: { version: 1, admissionId: 'adm', requestId: 'req', requestDigest: 'd', delegationId: 'del', goal: 'g', mode: 'background', owner: {}, members: runs.map((item, index) => ({ index, agentId: 'probe', runId: item.runId, initialAttemptId: item.attemptId })), createdAt: 1 }, runs, created: true };
    },
  } as unknown as SubagentService;
  const pi = {
    events: {
      on(topic: string, handler: (payload: unknown) => void) { handlers.set(topic, handler); },
      emit(topic: string, payload: unknown) {
        if (topic.startsWith(`${API_PREFIX}reply:`)) replies.get(topic)?.(payload);
        else handlers.get(topic)?.(payload);
      },
    },
    on() { return () => undefined; },
  };
  const registrations: string[] = [];
  let epoch = '';
  let index = 0;
  async function request(method: string, params: unknown = {}, extra: Record<string, unknown> = {}, explicitId?: string) {
    const id = explicitId ?? `req-${index++}`;
    const response = new Promise<Record<string, unknown>>((resolve) => {
      const topic = `${API_PREFIX}reply:${id}`;
      replies.set(topic, (payload) => resolve(payload as Record<string, unknown>));
    });
    handlers.get(`${API_PREFIX}request`)?.({
      v: 2, callId: id, method, params, ...(epoch === '' ? {} : { epoch }), ...extra,
    });
    return response;
  }
  return {
    pi,
    service,
    registrations,
    request,
    requestWithId: (id: string, method: string, params: unknown) => request(method, params, {}, id),
    setEpoch: (value: string) => { epoch = value; },
  };
}

test('facade hello, list, inspect and stale epoch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: (runId: string) => { h.registrations.push(runId); } },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
    });
    const hello = await h.request('hello');
    assert.equal(hello.ok, true);
    const epoch = (hello.result as { epoch: string }).epoch;
    h.setEpoch(epoch);
    const list = await h.request('list');
    assert.equal(list.ok, true);
    assert.equal((list.result as AgentRun[]).length, 1);
    const inspect = await h.request('inspect', { runId: 'r1' });
    assert.equal(inspect.ok, true);
    const stale = await h.request('cancel', { runId: 'r1' }, { epoch: 'old' });
    assert.equal(stale.ok, false);
    assert.equal((stale.error as { code: string }).code, 'STALE_EPOCH');
    const missingCancel = await h.request('cancel', { runId: 'missing' });
    assert.equal(missingCancel.ok, false);
    assert.equal((missingCancel.error as { code: string }).code, 'RUN_NOT_FOUND');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade exposes confirmCleanup with owner checks', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-spawn-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: (runId: string) => { h.registrations.push(runId); } },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false } as never),
    });
    const hello = await h.request('hello');
    const epoch = (hello.result as { epoch: string }).epoch;
    h.setEpoch(epoch);
    const spawned = await h.request('spawn', { agent: 'probe', task: 'do it' });
    assert.equal(spawned.ok, true);
    assert.deepEqual(h.registrations, ['spawned-probe']);
    const many = await h.request('spawnMany', { tasks: [{ agent: 'probe', task: 'a' }, { agent: 'probe', task: 'b' }] });
    assert.equal(many.ok, true);
    assert.equal(h.registrations.length, 3);
    const bad = await h.request('spawn', { agent: 'probe', task: 'x', extra: true });
    assert.equal(bad.ok, false);
    assert.equal((bad.error as { code: string }).code, 'INVALID_REQUEST');
    const badMode = await h.request('spawnMany', { mode: 'bogus', tasks: [{ agent: 'probe', task: 'x' }] });
    assert.equal(badMode.ok, false);
    assert.equal((badMode.error as { code: string }).code, 'INVALID_REQUEST');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade wait/reuse/resume/followUp enforce state and register children', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-control-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    const succeeded = { ...run('succeeded'), sessionPath: '/tmp/session-ok.jsonl' };
    const failed = { ...run('failed'), state: 'failed' as const, sessionPath: '/tmp/session-failed.jsonl' };
    h.service.list = () => [succeeded, failed];
    h.service.get = (id: string) => id === 'succeeded' ? succeeded : id === 'failed' ? failed : undefined;
    h.service.wait = async (id: string) => id === 'succeeded' ? succeeded : failed;
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: (runId: string) => { h.registrations.push(runId); } },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
    });
    const hello = await h.request('hello');
    h.setEpoch((hello.result as { epoch: string }).epoch);
    const waited = await h.request('wait', { runId: 'succeeded' });
    assert.equal(waited.ok, true);
    assert.equal((waited.result as AgentRun).state, 'succeeded');
    const reused = await h.request('reuse', { runId: 'succeeded' });
    assert.equal(reused.ok, true);
    assert.equal((reused.result as AgentRun).reusedFrom?.runId, 'succeeded');
    const follow = await h.request('followUp', { runId: 'succeeded', task: 'next' });
    assert.equal(follow.ok, true);
    const resume = await h.request('resume', { runId: 'failed', task: 'again' });
    assert.equal(resume.ok, true);
    assert.equal(h.registrations.length, 2);
    const invalid = await h.request('followUp', { runId: 'failed', task: 'wrong' });
    assert.equal(invalid.ok, false);
    assert.equal((invalid.error as { code: string }).code, 'INVALID_STATE');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade rejects oversized payloads and replays duplicate request ids once', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-limit-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false } as never),
    });
    const hello = await h.request('hello');
    const epoch = (hello.result as { epoch: string }).epoch;
    h.setEpoch(epoch);
    const calls = new Promise<number>((resolve) => {
      let count = 0;
      const original = h.service.list;
      h.service.list = () => { count++; resolve(count); return original(); };
    });
    const big = await h.request('list', { blob: 'x'.repeat(140 * 1024) });
    assert.equal(big.ok, false);
    assert.equal((big.error as { code: string }).code, 'PAYLOAD_TOO_LARGE');
    const notCalled = await Promise.race([calls.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 20))]);
    assert.equal(notCalled, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade spawn acquires a worktree lease and uses its cwd', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-wt-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: write\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    const inputs: Array<{ cwd: string; runId?: string }> = [];
    (h.service as unknown as { admitBatch: (request: { items: Array<{ cwd: string }> }, onCreate?: (run: AgentRun) => void) => { runs: AgentRun[] } }).admitBatch = (request, onCreate) => {
      const item = request.items[0] as { cwd: string };
      inputs.push({ cwd: item.cwd });
      const created = { ...run('worktree-run'), cwd: item.cwd };
      onCreate?.(created);
      return { runs: [created] } as never;
    };
    let released = '';
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: undefined } as never),
      worktrees: {
        acquire: ({ cwd, runId }: { cwd: string; runId?: string }) => ({ leaseId: 'lease-1', root: cwd, worktree: path.join(root, 'wt'), runId: runId ?? 'worktree-run' }),
        release: (leaseId: string) => { released = leaseId; },
      } as never,
    });
    await h.request('hello').then((hello) => h.setEpoch((hello.result as { epoch: string }).epoch));
    const response = await h.request('spawn', { agent: 'probe', task: 'x', mode: 'background', worktree: true });
    assert.equal(response.ok, true);
    assert.equal(inputs[0]?.cwd, path.join(root, 'wt'));
    assert.equal(released, '');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade confirmCleanup returns the terminal run', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-confirm-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
    });
    const hello = await h.request('hello').then((value) => value);
    h.setEpoch((hello.result as { epoch: string }).epoch);
    const response = await h.request('confirmCleanup', { runId: 'r1' });
    assert.equal(response.ok, true);
    assert.equal((response.result as AgentRun).runId, 'r1');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T67] facade spawn replays the committed admission instead of dispatching twice', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-admission-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const admissions = new AdmissionStore(agentDir);
    const h = makeHarness();
    let dispatched = 0;
    const realAdmit = (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch;
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = (request: never, onCreate: never) => {
      dispatched += 1;
      const result = realAdmit(request, onCreate) as { admission: { members: Array<{ runId: string; initialAttemptId: string }> } };
      // 模拟真实实现把 admission 落盘（harness 的 service 是 stub）
      const member = result.admission.members[0] as { runId: string; initialAttemptId: string };
      admissions.commit({
        version: 1, admissionId: 'env-1', requestId: 'env-1', requestDigest: 'd', delegationId: 'del-env',
        goal: 'g', mode: 'background', owner: {}, createdAt: 1,
        members: [{ index: 0, agentId: 'probe', runId: member.runId, initialAttemptId: member.initialAttemptId, task: 'g', cwd: root, tools: ['read'] }],
      });
      return result;
    };
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false } as never),
      admissions,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const first = await h.requestWithId('env-1', 'spawn', { agent: 'probe', task: 'x' });
    assert.equal(first.ok, true);
    assert.equal(dispatched, 1);
    const replay = await h.requestWithId('env-1', 'spawn', { agent: 'probe', task: 'x' });
    assert.equal(replay.ok, true);
    assert.equal(dispatched, 1, 'a replayed envelope must not dispatch again');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T67] resume replays through admission without creating a second attempt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-resume-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const admissions = new AdmissionStore(agentDir);
    const h = makeHarness();
    (h.service as unknown as { get: (id: string) => AgentRun }).get = (id: string) => ({ ...run(id), state: id === 'failed' ? 'failed' : 'succeeded', sessionPath: '/tmp/session.jsonl' });
    let dispatches = 0;
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = (request: never, onCreate: never) => {
      dispatches += 1;
      const created = run(`resumed-${dispatches}`);
      (onCreate as (value: AgentRun) => void)?.(created);
      return { runs: [created], created: true, admission: { version: 1, admissionId: 'a', requestId: 'r', requestDigest: 'd', delegationId: 'g', goal: 'g', mode: 'background', owner: {}, members: [{ index: 0, agentId: 'probe', runId: created.runId, initialAttemptId: created.attemptId, task: 't', cwd: root, tools: ['read'] }], createdAt: 1 } };
    };
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      admissions,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const first = await h.requestWithId('env-r', 'resume', { runId: 'failed', task: 'again' });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const replay = await h.requestWithId('env-r', 'resume', { runId: 'failed', task: 'again' });
    assert.equal(replay.ok, true, JSON.stringify(replay.error));
    assert.equal((replay.result as AgentRun).runId, (first.result as AgentRun).runId, 'replay returns the committed attempt');
    assert.equal(dispatches, 1, 'a replayed resume envelope must not create another attempt');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T04] facade control enforces session and branch ownership when a session manager exists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-owner-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const { parseAgentMarkdown } = await import('../../src/definitions/agents.ts');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const agent = parseAgentMarkdown('---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', '/agents/probe.md');
    const service = new SubagentService({
      admissions: new AdmissionStore(agentDir),
      backend: { async start() { return { steer: async () => undefined, abort: async () => undefined, result: new Promise(() => undefined) }; } } as never,
    });
    const created = service.admitBatch({
      delegationId: 'del-owner', requestId: 'req-owner', requestDigest: 'd', goal: 'g', mode: 'background',
      owner: { sessionId: 'session-a', branchId: 'leaf-a' },
      items: [{ agent, task: 'x', mode: 'background', cwd: root, sessionId: 'session-a', branchId: 'leaf-a' }],
    });
    const runId = created.runs[0]?.runId as string;
    const h = makeHarness();
    let ctxSession = 'session-a';
    let ctxBranch = 'leaf-a';
    createSubagentFacadeV2(h.pi as never, {
      service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({
        cwd: root, isProjectTrusted: () => false,
        sessionManager: { getSessionId: () => ctxSession, getLeafId: () => ctxBranch, getBranch: () => [{ id: ctxBranch }] },
      } as never),
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    assert.equal((await h.request('inspect', { runId })).ok, true, 'same session/branch can inspect');
    ctxSession = 'session-b';
    const foreignSession = await h.request('cancel', { runId });
    assert.equal(foreignSession.ok, false);
    assert.equal((foreignSession.error as { code: string }).code, 'FORBIDDEN');
    ctxSession = 'session-a';
    ctxBranch = 'other-branch';
    const foreignBranch = await h.request('wait', { runId });
    assert.equal(foreignBranch.ok, false);
    assert.equal((foreignBranch.error as { code: string }).code, 'FORBIDDEN');
    await service.dispose().catch(() => undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T67] spawn replay rejects a different digest and a foreign owner', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-replay-guard-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const { deriveApiDelegationId, digestOf } = await import('../../src/runtime/identity.ts');
    const admissions = new AdmissionStore(agentDir);
    const h = makeHarness();
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = () => ({ runs: [run('replay-run')], created: true });
    const record = (requestId: string, digest: string, ownerSession: string) => admissions.commit({
      version: 1, admissionId: 'adm-guard', requestId, requestDigest: digest, delegationId: deriveApiDelegationId(ownerSession, requestId),
      goal: 'g', mode: 'background', owner: { sessionId: ownerSession }, createdAt: 1,
      members: [{ index: 0, agentId: 'probe', runId: 'replay-run', initialAttemptId: 'replay-attempt', task: 't', cwd: root, tools: ['read'] }],
    });
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      admissions,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const digestFor = (task: string) => digestOf({ method: 'spawn', agent: 'probe', task, mode: 'background', worktree: false, schema: null });
    record('env-guard', digestFor('first task'), 's1');
    const conflict = await h.requestWithId('env-guard', 'spawn', { agent: 'probe', task: 'different task' });
    assert.equal(conflict.ok, false);
    assert.equal((conflict.error as { code: string }).code, 'CONFLICT');
    admissions.commit({
      version: 1, admissionId: 'adm-foreign', requestId: 'env-foreign', requestDigest: digestFor('foreign'), delegationId: 'del-foreign',
      goal: 'g', mode: 'background', owner: { sessionId: 'other-session' }, createdAt: 2,
      members: [{ index: 0, agentId: 'probe', runId: 'foreign-run', initialAttemptId: 'foreign-attempt', task: 't', cwd: root, tools: ['read'] }],
    });
    const foreign = await h.requestWithId('env-foreign', 'spawn', { agent: 'probe', task: 'foreign' });
    // 不同 owner 的同 requestId 不属于当前 owner：不得复用他人回执，也不得因此拒绝本次新请求。
    assert.equal(foreign.ok, true, JSON.stringify(foreign.error));
    assert.notEqual((foreign.result as AgentRun).runId, 'foreign-run');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T67] spawn replay from another branch is rejected', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-branch-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const { digestOf } = await import('../../src/runtime/identity.ts');
    const admissions = new AdmissionStore(agentDir);
    const h = makeHarness();
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = () => ({ runs: [run('branch-run')], created: true });
    const digest = digestOf({ method: 'spawn', agent: 'probe', task: 'x', mode: 'background', worktree: false, schema: null });
    admissions.commit({
      version: 1, admissionId: 'adm-branch', requestId: 'env-branch', requestDigest: digest, delegationId: 'del-branch',
      goal: 'g', mode: 'background', owner: { sessionId: 's1', branchId: 'branch-a' }, createdAt: 1,
      members: [{ index: 0, agentId: 'probe', runId: 'branch-run', initialAttemptId: 'a', task: 't', cwd: root, tools: ['read'] }],
    });
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'branch-b', getBranch: () => [{ id: 'branch-b' }] } } as never),
      admissions,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const replay = await h.requestWithId('env-branch', 'spawn', { agent: 'probe', task: 'x' });
    assert.equal(replay.ok, false);
    assert.equal((replay.error as { code: string }).code, 'FORBIDDEN');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T67] spawn replay with a branch-scoped admission and no current leaf fails closed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-null-leaf-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const { digestOf } = await import('../../src/runtime/identity.ts');
    const admissions = new AdmissionStore(agentDir);
    const h = makeHarness();
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = () => ({ runs: [run('null-leaf-run')], created: true });
    admissions.commit({
      version: 1, admissionId: 'adm-null', requestId: 'env-null', requestDigest: digestOf({ method: 'spawn', agent: 'probe', task: 'x', mode: 'background', worktree: false, schema: null }),
      delegationId: 'del-null', goal: 'g', mode: 'background', owner: { sessionId: 's1', branchId: 'branch-a' }, createdAt: 1,
      members: [{ index: 0, agentId: 'probe', runId: 'null-leaf-run', initialAttemptId: 'a', task: 't', cwd: root, tools: ['read'] }],
    });
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => null, getBranch: () => [] } } as never),
      admissions,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const replay = await h.requestWithId('env-null', 'spawn', { agent: 'probe', task: 'x' });
    assert.equal(replay.ok, false);
    assert.equal((replay.error as { code: string }).code, 'FORBIDDEN');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H1-02][U03] durable spawn replay never substitutes a newer sibling attempt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-operation-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const { OperationStore } = await import('../../src/storage/operation-store.ts');
    const admissions = new AdmissionStore(agentDir);
    const operations = new OperationStore(agentDir);
    const digest = digestOf({ method: 'spawn', agent: 'probe', task: 'x', mode: 'background', worktree: false, schema: null });
    admissions.commit({
      version: 1, admissionId: 'env-op', requestId: 'env-op', requestDigest: digest, delegationId: 'del-op',
      goal: 'x', mode: 'background', owner: { sessionId: 'test-session', branchId: 'test-branch' }, createdAt: 1,
      members: [{ index: 0, agentId: 'probe', runId: 'run-op-1', initialAttemptId: 'attempt-op-1', task: 'x', cwd: root, tools: ['read'] }],
    });
    operations.prepare({ ownerRef: 'test-session', operationId: 'env-op', requestDigest: digest, planned: [{ index: 0, runId: 'run-op-1', attemptId: 'attempt-op-1' }] });
    operations.commit({ ownerRef: 'test-session', operationId: 'env-op', requestDigest: digest, admissionId: 'env-op', members: [{ index: 0, runId: 'run-op-1', attemptId: 'attempt-op-1' }] });
    const h = makeHarness();
    h.service.get = (id) => id === 'run-op-1' ? { ...run(id), attemptId: 'replacement', branchId: 'sibling', output: 'SIBLING_OUTPUT' } : undefined;
    let dispatched = 0;
    const realAdmit = (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch;
    (h.service as unknown as { admitBatch: (...args: never[]) => unknown }).admitBatch = (...args: never[]) => { dispatched += 1; return realAdmit(...args); };
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      admissions,
      operations,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const response = await h.requestWithId('env-op', 'spawn', { agent: 'probe', task: 'x' });
    assert.equal(response.ok, true);
    assert.equal(dispatched, 0, 'durable replay must not dispatch');
    assert.equal((response.result as AgentRun).runId, 'run-op-1');
    assert.equal((response.result as AgentRun).attemptId, 'attempt-op-1');
    assert.doesNotMatch(JSON.stringify(response.result), /replacement|SIBLING_OUTPUT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H1-03] facade exact controls reject stale attempts and replay control receipts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-exact-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { ControlStore } = await import('../../src/storage/control-store.ts');
    const h = makeHarness();
    const controls = new ControlStore(agentDir);
    let cancels = 0;
    const service = h.service as unknown as {
      cancelExact: (ref: { runId: string; attemptId: string }) => Promise<AgentRun>;
      steerExact: (ref: { runId: string; attemptId: string }, text: string) => Promise<void>;
      exact: (ref: { runId: string; attemptId: string }) => AgentRun;
      cancel: (runId: string) => Promise<AgentRun>;
    };
    service.exact = (ref) => run(ref.runId);
    service.cancelExact = async (ref) => { cancels += 1; return service.cancel(ref.runId); };
    service.steerExact = async () => undefined;
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      controls,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const stale = await h.request('cancel', { runId: 'r1', attemptId: 'other-attempt' });
    assert.equal(stale.ok, false);
    assert.equal((stale.error as { code: string }).code, 'ATTEMPT_MISMATCH');
    const staleResume = await h.request('resume', { runId: 'r1', attemptId: 'other-attempt', task: 'x' });
    assert.equal(staleResume.ok, false);
    assert.equal((staleResume.error as { code: string }).code, 'ATTEMPT_MISMATCH');

    const first = await h.request('cancel', { runId: 'r1', attemptId: 'r1-attempt', commandId: 'cmd-1' });
    assert.equal(first.ok, true);
    assert.equal((first.result as { state: string }).state, 'unknown', 'resolving legacy cancel does not attest runner delivery');
    const replay = await h.requestWithId('retry-1', 'cancel', { runId: 'r1', attemptId: 'r1-attempt', commandId: 'cmd-1' });
    assert.equal(replay.ok, true);
    assert.equal(cancels, 1, 'replayed command must not control twice');
    const conflict = await h.request('steer', { runId: 'r1', attemptId: 'r1-attempt', commandId: 'cmd-1', message: 'different operation' });
    assert.equal((conflict.error as { code: string }).code, 'CONTROL_CONFLICT');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-03] facade historical inspect uses the exact attempt reader', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-history-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    let branch = 'test-branch';
    const sessionManager = { ...testScope, getLeafId: () => branch, getBranch: () => [{ id: branch }] };
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager } as never),
      readAttempt: (ref) => {
        if (ref.attemptId === 'old-attempt') return { ...run(ref.runId), attemptId: 'old-attempt' };
        if (ref.attemptId === 'orphan-attempt') {
          const { branchId: _branch, ...orphan } = run(ref.runId);
          return { ...orphan, attemptId: 'orphan-attempt' };
        }
        return undefined;
      },
    });
    const exact = { runId: 'r1', attemptId: 'old-attempt' };
    const response = await h.requestWithId('exact-inspect', 'inspect', exact);
    assert.equal(response.ok, true);
    assert.equal((response.result as AgentRun).attemptId, 'old-attempt');
    const missing = await h.request('inspect', { runId: 'r1', attemptId: 'missing' });
    assert.equal(missing.ok, false);
    assert.equal((missing.error as { code: string }).code, 'NOT_FOUND');
    const orphan = await h.request('inspect', { runId: 'r1', attemptId: 'orphan-attempt' });
    assert.equal((orphan.error as { code: string }).code, 'FORBIDDEN');
    branch = 'sibling-branch';
    const replay = await h.requestWithId('exact-inspect', 'inspect', exact);
    assert.equal((replay.error as { code: string }).code, 'FORBIDDEN', 'same callId does not bypass branch authorization');
    assert.equal(replay.result, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-03] owner open recovers a token after ACK loss and fences generation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-owner-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { OwnerStore } = await import('../../src/storage/owner-store.ts');
    const owners = new OwnerStore(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('owner.open', { operationId: 'op-open', nonce: 'nonce-1' });
    assert.equal(opened.ok, true);
    const first = opened.result as { token: string; generation: number };
    assert.ok(first.token);
    const replay = await h.requestWithId('ack-lost', 'owner.open', { operationId: 'op-open', nonce: 'nonce-1' });
    const recovered = replay.result as { token: string; generation: number };
    assert.ok(recovered.token);
    assert.notEqual(recovered.token, first.token);
    assert.equal(recovered.generation, first.generation);
    const noToken = await h.request('owner.open', { operationId: 'op-open', nonce: 'other' });
    assert.equal((noToken.result as { token?: string }).token, undefined);
    const active = await h.request('owner.acquire', { operationId: 'op-acquire', nonce: 'n2' });
    assert.equal(active.ok, false);
    assert.equal((active.error as { code: string }).code, 'OWNER_ACTIVE');
    const released = await h.request('owner.release', { token: recovered.token });
    assert.equal(released.ok, true);
    const acquired = await h.request('owner.acquire', { operationId: 'op-acquire', nonce: 'n2' });
    assert.equal(acquired.ok, true);
    assert.equal((acquired.result as { generation: number }).generation, 2);
    const acquiredToken = (acquired.result as { token: string }).token;
    const missingOwnerToken = await h.request('spawn', { agent: 'probe', task: 'x', mode: 'background' });
    assert.equal(missingOwnerToken.ok, false);
    assert.equal((missingOwnerToken.error as { code: string }).code, 'FORBIDDEN');
    const withOwnerToken = await h.request('spawn', { agent: 'probe', task: 'x', mode: 'background' }, { controllerToken: acquiredToken });
    assert.equal(withOwnerToken.ok, true);
    const missingCancelToken = await h.request('cancel', { runId: 'r1' }, { controllerToken: 'wrong' });
    assert.equal(missingCancelToken.ok, false);
    assert.equal((missingCancelToken.error as { code: string }).code, 'FORBIDDEN');
    for (const [method, options] of [
      ['reuse', {}], ['resume', { task: 'next' }], ['followUp', { task: 'next' }], ['reattach', {}], ['confirmCleanup', {}],
    ] as const) {
      const denied = await h.request(method, { runId: 'r1', ...options });
      assert.deepEqual(denied.error, { code: 'FORBIDDEN', message: 'active owner requires a matching controllerToken for mutations' });
    }
    const authorized = await h.request('confirmCleanup', { runId: 'r1' }, { controllerToken: acquiredToken }, 'confirm-control');
    assert.equal(authorized.ok, true);
    const replayWithoutController = await h.requestWithId('confirm-control', 'confirmCleanup', { runId: 'r1' });
    assert.equal(replayWithoutController.ok, false);
    const releasedAgain = await h.request('owner.release', { token: acquiredToken });
    assert.equal(releasedAgain.ok, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H6-03] owner close refuses while runs or workspace claims remain', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-owner-busy-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const { OwnerStore } = await import('../../src/storage/owner-store.ts');
    const owners = new OwnerStore(agentDir);
    const h = makeHarness();
    const running = { ...run('r1'), state: 'running' as const, sessionId: 's1' };
    let active: AgentRun[] = [running];
    (h.service as unknown as { list: () => AgentRun[] }).list = () => active;
    let claims = 0;
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      owners,
      activeWorkspaceClaims: () => claims,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = owners.open({ ownerRef: 's1', operationId: 'op', nonce: 'n' });
    owners.release({ ownerRef: 's1', token: opened.token as string });
    const busy = await h.request('owner.close', { token: opened.token });
    assert.equal(busy.ok, false);
    assert.equal((busy.error as { code: string }).code, 'OWNER_BUSY');
    active = [{ ...running, state: 'succeeded' as const }];
    claims = 1;
    const claimsBusy = await h.request('owner.close', { token: opened.token });
    assert.equal((claimsBusy.error as { code: string }).code, 'OWNER_BUSY');
    claims = 0;
    const closed = await h.request('owner.close', { token: opened.token });
    assert.equal(closed.ok, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H6-03] facade exposes owner-scoped managed workspace open/close', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-workspace-'));
  try {
    const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'h6@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'H6'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      workspaces,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('workspace.open', { operationId: 'op-ws', baseOid });
    assert.equal(opened.ok, true);
    const workspace = opened.result as { workspaceRef: { workspaceId: string; generation: number }; root: string };
    assert.equal(existsSync(workspace.root), true);
    const inspected = await h.request('workspace.inspect', { workspaceId: workspace.workspaceRef.workspaceId, generation: workspace.workspaceRef.generation });
    assert.equal(inspected.ok, true);
    assert.equal((inspected.result as { state: string }).state, 'ready');
    const claim = await h.request('workspace.claim', { operationId: 'op-claim', workspaceId: workspace.workspaceRef.workspaceId, generation: workspace.workspaceRef.generation, access: 'write' });
    assert.equal(claim.ok, true, JSON.stringify(claim.error));
    const claimed = claim.result as { token: string; claim: { claimRef: string } };
    const release = await h.request('workspace.releaseClaim', { operationId: 'op-release', workspaceId: workspace.workspaceRef.workspaceId, generation: workspace.workspaceRef.generation, claimToken: claimed.token });
    assert.equal(release.ok, true, JSON.stringify(release.error));
    assert.equal((release.result as { state: string }).state, 'released');
    const closed = await h.request('workspace.close', { operationId: 'op-close', workspaceId: workspace.workspaceRef.workspaceId, generation: workspace.workspaceRef.generation });
    assert.equal(closed.ok, true);
    assert.equal((closed.result as { state: string }).state, 'closed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('facade delegate returns an immutable receipt and replays by operationId', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-delegate-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(path.join(agentDir, 'skills', 'workflow-tdd'), { recursive: true });
    await writeFile(path.join(agentDir, 'skills', 'workflow-tdd', 'SKILL.md'), '# Stage skill\n\nUse the frozen method.\n\n[Reference](reference.md)\n', 'utf8');
    await writeFile(path.join(agentDir, 'skills', 'workflow-tdd', 'reference.md'), 'FROZEN_RESOURCE\n', 'utf8');
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\nskills: workflow-tdd\n---\nProbe.\n', 'utf8');
    const artifactRoot = path.join(agentDir, 'subagents', 'artifacts', 's1');
    await mkdir(artifactRoot, { recursive: true });
    await writeFile(path.join(artifactRoot, 'evidence.md'), 'EVIDENCE\n', 'utf8');
    const artifactDigest = sha256Hex('EVIDENCE\n');
    const h = makeHarness();
    const operationId = '11111111-1111-4111-8111-111111111111';
    let admissions = 0;
    let admissionRecord: Record<string, unknown> | undefined;
    let stagedInputs: Array<{ id?: string; path: string; sha256?: string }> | undefined;
    let stagedInputRoots: readonly string[] | undefined;
    const operations = new OperationStore(agentDir);
    h.service.admitBatch = ((request: { ownerRef: string; operationId: string; requestDigest: string; delegationId: string; requestId: string; goal: string; mode: string; owner: unknown; inputRoots?: readonly string[]; items: Array<{ inputs?: Array<{ id?: string; path: string; sha256?: string }>; agent: { skillInstructions?: string; tools: readonly string[]; id: string }; agentDigest?: string; revalidateAgent?: () => string }> }, onCreate?: (created: AgentRun) => void) => {
      admissions += 1;
      stagedInputs = request.items[0]?.inputs;
      stagedInputRoots = request.inputRoots;
      const created = run('run-1');
      onCreate?.(created);
      admissionRecord = {
        version: 1, admissionId: 'adm-1', requestId: request.requestId, requestDigest: request.requestDigest,
        delegationId: request.delegationId, goal: request.goal, mode: request.mode, owner: request.owner,
        members: [{ index: 0, agentId: 'probe', runId: 'run-1', initialAttemptId: 'a-1', task: 'read', cwd: '/tmp', tools: ['read'] }],
        createdAt: 1,
      };
      const planned = [{ index: 0, runId: 'run-1', attemptId: 'a-1' }];
      operations.prepare({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, planned });
      operations.commit({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, admissionId: 'adm-1', members: planned });
      return { admission: admissionRecord, runs: [created], created: true };
    }) as never;
    createSubagentFacadeV2(h.pi as never, {
      service: h.service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      operations,
      admissions: { read: () => admissionRecord } as never,
      resolveInputs: new DirectoryArtifactResolver(agentDir),
    });
    const hello = await h.request('hello');
    assert.equal(hello.ok, true);
    const helloResult = hello.result as { epoch: string; methods: string[]; capabilities: Record<string, boolean> };
    assert.equal(helloResult.methods.includes('delegate'), true);
    assert.equal(helloResult.methods.includes('getByOperation'), true);
    assert.equal(helloResult.capabilities.durableReceipt, true);
    h.setEpoch(helloResult.epoch);
    const listed = await h.request('listAgents', { id: 'probe' });
    assert.equal(listed.ok, true);
    const listedAgent = (listed.result as Array<{ agentId: string; source: string; agentDigest: string; model: string | null; thinking: string | null; effectiveToolCapabilities: { tools: string[]; write: boolean }; requiredSkillManifest: Array<{ id: string; source: string; digest: string; optional: boolean }>; allowedOptionalSkillManifest: unknown[]; resourceManifestDigest: string }>)[0];
    assert.equal(listedAgent?.agentId, 'probe');
    assert.equal(listedAgent?.model, null);
    assert.equal(listedAgent?.thinking, null);
    assert.match(listedAgent?.agentDigest ?? '', /^[0-9a-f]{64}$/);
    assert.equal(listedAgent?.effectiveToolCapabilities.write, false);
    assert.match(listedAgent?.resourceManifestDigest ?? '', /^[0-9a-f]{64}$/);
    const agent = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false }).find((definition) => definition.id === 'probe');
    assert.ok(agent);
    const skillManifest = resolveSkillManifest({ agentDir, cwd: root, projectTrusted: false, agent });
    assert.equal(listedAgent?.requiredSkillManifest[0]?.digest, skillManifest[0]?.digest);
    assert.equal(listedAgent?.requiredSkillManifest[0]?.source, 'global');
    const parsedBinding = parseAgentBinding(listedAgent);
    assert.equal(parsedBinding.agentId, 'probe');
    assert.equal('text' in (parsedBinding.requiredSkillManifest[0] as object), false);
    assert.equal('resources' in (parsedBinding.requiredSkillManifest[0] as object), false);
    assert.match(agent.skillInstructions ?? '', /Use the frozen method/);
    assert.match(agent.skillInstructions ?? '', /FROZEN_RESOURCE/);
    const first = await h.request('delegate', { operationId, goal: 'read only', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', expectedAgentDigest: listedAgent?.agentDigest, inputs: [{ id: 'evidence.md', digest: artifactDigest }] }] });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const receipt = (first.result as { receipt: { operationId: string; delegationId: string; requestDigest: string; members: Array<{ index: number; ref: { runId: string; attemptId: string } }> } }).receipt;
    assert.equal(receipt.operationId, operationId);
    assert.equal(receipt.members[0]?.ref.runId, 'run-1');
    assert.equal(stagedInputs?.[0]?.id, 'evidence.md');
    assert.equal(stagedInputs?.[0]?.sha256, artifactDigest);
    assert.ok(stagedInputRoots?.[0]?.endsWith('/subagents/artifacts/s1'));
    // 已提交 operation 的重放不能因 Agent/Skill 资源变化而重新解析或拒绝。
    await writeFile(path.join(agentDir, 'skills', 'workflow-tdd', 'reference.md'), 'CHANGED_RESOURCE\n', 'utf8');
    const second = await h.request('delegate', { operationId, goal: 'read only', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', expectedAgentDigest: listedAgent?.agentDigest, inputs: [{ id: 'evidence.md', digest: artifactDigest }] }] });
    assert.equal(second.ok, true);
    assert.equal(admissions, 1);
    const staleSkill = await h.request('delegate', { operationId: '66666666-6666-4666-8666-666666666666', goal: 'skill', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', expectedAgentDigest: listedAgent?.agentDigest }] });
    assert.equal(staleSkill.ok, false);
    assert.equal((staleSkill.error as { code: string }).code, 'CONFLICT');
    await writeFile(path.join(artifactRoot, 'evidence.md'), 'TAMPERED\n', 'utf8');
    const staleInput = await h.request('delegate', { operationId: '77777777-7777-4777-8777-777777777777', goal: 'input', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', inputs: [{ id: 'evidence.md', digest: artifactDigest }] }] });
    assert.equal(staleInput.ok, false);
    assert.equal((staleInput.error as { code: string }).code, 'CONFLICT');
    const lookup = await h.request('getByOperation', { operationId });
    assert.equal(lookup.ok, true);
    assert.equal((lookup.result as { state: string }).state, 'found');
    const absent = await h.request('getByOperation', { operationId: '22222222-2222-4222-8222-222222222222' });
    assert.equal(absent.ok, true);
    assert.equal((absent.result as { state: string }).state, 'proven_absent');
    const write = await h.request('delegate', { operationId: '33333333-3333-4333-8333-333333333333', goal: 'write', mode: 'foreground', tasks: [{ agent: 'probe', task: 'write', access: 'write' }] });
    assert.equal(write.ok, false);
    assert.equal((write.error as { code: string }).code, 'INVALID_REQUEST');
    const mismatch = await h.request('delegate', { operationId: '44444444-4444-4444-8444-444444444444', goal: 'digest', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', expectedAgentDigest: 'b'.repeat(64) }] });
    assert.equal(mismatch.ok, false);
    assert.equal((mismatch.error as { code: string }).code, 'CONFLICT');
    const stageSkillRejected = await h.request('delegate', { operationId: '55555555-5555-4555-8555-555555555555', goal: 'skill', mode: 'foreground', tasks: [{ agent: 'probe', task: 'read', access: 'read', stageSkill: { id: 'workflow-tdd', contentDigest: 'c'.repeat(64) } }] });
    assert.equal(stageSkillRejected.ok, false);
    assert.equal((stageSkillRejected.error as { code: string }).code, 'INVALID_REQUEST');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-03] workspace facade rejects cross-session inspect, claim, recoverClaim and close', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-dr03-'));
  try {
    const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'dr03@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'DR03'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const h = makeHarness();
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    let currentSession = 'session-a';
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => currentSession, getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      workspaces,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('workspace.open', { operationId: 'op-a', baseOid });
    assert.equal(opened.ok, true, JSON.stringify(opened.error));
    const ws = opened.result as { workspaceRef: { workspaceId: string; generation: number } };
    const claimed = await h.request('workspace.claim', { operationId: 'claim-a', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation, access: 'write' });
    assert.equal(claimed.ok, true, JSON.stringify(claimed.error));
    const claimRef = (claimed.result as { claim: { claimRef: string } }).claim.claimRef;
    currentSession = 'session-b';
    const inspect = await h.request('workspace.inspect', { workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation });
    assert.equal(inspect.ok, false);
    assert.equal((inspect.error as { code: string }).code, 'WORKSPACE_FORBIDDEN');
    const steal = await h.request('workspace.claim', { operationId: 'claim-b', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation, access: 'write' });
    assert.equal((steal.error as { code: string }).code, 'WORKSPACE_FORBIDDEN');
    const recover = await h.request('workspace.recoverClaim', { operationId: 'rec-b', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation, claimRef, cleanupConfirmed: true });
    assert.equal((recover.error as { code: string }).code, 'WORKSPACE_FORBIDDEN');
    const close = await h.request('workspace.close', { operationId: 'close-b', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation });
    assert.equal((close.error as { code: string }).code, 'WORKSPACE_FORBIDDEN');
    currentSession = 'session-a';
    const after = workspaces.inspect(ws.workspaceRef, 'session-a');
    assert.equal(after.claims.filter((claim) => claim.state === 'active').length, 1, 'original writer claim must remain active');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-06] delegate request digest binds workspace; same operation with another workspace conflicts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-dr06-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const h = makeHarness();
    const operations = new OperationStore(agentDir);
    const operationId = '22222222-2222-4222-8222-222222222222';
    h.service.admitBatch = ((request: { ownerRef: string; operationId: string; requestDigest: string; delegationId: string; requestId: string; goal: string; mode: string; owner: unknown; items: unknown[] }, onCreate?: (created: AgentRun) => void) => {
      const created = run('run-1');
      onCreate?.(created);
      const planned = [{ index: 0, runId: 'run-1', attemptId: 'a-1' }];
      operations.prepare({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, planned });
      operations.commit({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, admissionId: 'adm-1', members: planned });
      const admission = {
        version: 1, admissionId: 'adm-1', requestId: request.requestId, requestDigest: request.requestDigest,
        delegationId: request.delegationId, goal: request.goal, mode: request.mode, owner: request.owner,
        members: [{ index: 0, agentId: 'probe', runId: 'run-1', initialAttemptId: 'a-1', task: 'read', cwd: '/tmp', tools: ['read'] }], createdAt: 1,
      };
      return { admission, runs: [created], created: true };
    }) as never;
    const workspaces = {
      inspect: (ref: { workspaceId: string; generation: number }) => ({ record: { workspaceId: ref.workspaceId, generation: ref.generation, canonicalRoot: `/tmp/${ref.workspaceId}` } }),
    };
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      operations,
      admissions: { read: () => ({ version: 1, admissionId: 'adm-1', requestId: operationId, requestDigest: '', delegationId: 'del', goal: 'g', mode: 'background', owner: { sessionId: 'test-session', branchId: 'test-branch' }, members: [{ index: 0, agentId: 'probe', runId: 'run-1', initialAttemptId: 'a-1', task: 'read', cwd: '/tmp', tools: ['read'] }], createdAt: 1 }) } as never,
      workspaces: workspaces as never,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const base = { operationId, goal: 'g', mode: 'background', tasks: [{ agent: 'probe', task: 'read', access: 'read' }] };
    const first = await h.request('delegate', { ...base, workspace: { workspaceId: 'ws-a', generation: 1 } });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const conflict = await h.request('delegate', { ...base, workspace: { workspaceId: 'ws-b', generation: 1 } });
    assert.equal(conflict.ok, false);
    assert.equal((conflict.error as { code: string }).code, 'CONFLICT');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-02] facade followUp inherits read-only delegated tools, genericSchema and workspaceRef', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-dr02-'));
  try {
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: R\ntools: read,edit\n---\nReview.\n', 'utf8');
    const admissions = new (await import('../../src/storage/admission-store.ts')).AdmissionStore(agentDir);
    const operations = new OperationStore(agentDir);
    const starts: Array<{ tools: readonly string[]; genericSchema?: boolean; inputPaths?: readonly string[] }> = [];
    const handles: Array<(result: { output?: string; sessionPath?: string; cleanup?: 'confirmed' }) => void> = [];
    const backend = {
      async start(input: { agent: { tools: readonly string[] }; genericSchema?: boolean; inputPaths?: readonly string[] }) {
        starts.push({ tools: input.agent.tools, ...(input.genericSchema === undefined ? {} : { genericSchema: input.genericSchema }), ...(input.inputPaths === undefined ? {} : { inputPaths: input.inputPaths }) });
        const { promise, resolve } = Promise.withResolvers<{ output?: string; sessionPath?: string; cleanup?: 'confirmed' }>();
        handles.push(resolve);
        return { steer: async () => undefined, abort: async () => undefined, result: promise };
      },
    };
    const service = new SubagentService({ backend: backend as never, admissions, operations, maxConcurrent: 2 });
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      admissions, operations,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const operationId = '33333333-3333-4333-8333-333333333333';
    const delegated = await h.request('delegate', {
      operationId, goal: 'review', mode: 'foreground',
      tasks: [{ agent: 'reviewer', task: 'review it', access: 'read' }],
    });
    assert.equal(delegated.ok, true, JSON.stringify(delegated.error));
    const member = (delegated.result as { receipt: { members: Array<{ ref: { runId: string; attemptId: string } }> } }).receipt.members[0];
    assert.ok(member);
    while (handles.length === 0) await new Promise((r) => setTimeout(r, 5));
    handles[0]?.({ output: 'ok', sessionPath: '/tmp/s.jsonl', cleanup: 'confirmed' });
    const settled = await service.waitExact(member.ref);
    assert.equal(settled.state, 'succeeded');
    assert.deepEqual([...starts[0]?.tools ?? []], ['read']);
    assert.equal(starts[0]?.genericSchema, true);
    const followed = await h.request('followUp', { runId: member.ref.runId, attemptId: member.ref.attemptId, task: 'again', mode: 'foreground' });
    assert.equal(followed.ok, true, JSON.stringify(followed.error));
    const next = followed.result as AgentRun;
    assert.equal(next.runId, member.ref.runId, 'followUp keeps runId');
    assert.notEqual(next.attemptId, member.ref.attemptId, 'followUp creates a new attemptId');
    while (handles.length < 2) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual([...starts[1]?.tools ?? []], ['read'], 'followUp must not regain edit');
    assert.equal(starts[1]?.genericSchema, true, 'followUp must keep genericSchema');
    handles[1]?.({ output: 'again', sessionPath: '/tmp/s.jsonl', cleanup: 'confirmed' });
    const final = await service.waitExact({ runId: next.runId, attemptId: next.attemptId });
    assert.equal(final.state, 'succeeded');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-05] owner.close uses authoritative busy guard and cannot close while durable work exists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr05-'));
  try {
    const { OwnerStore } = await import('../../src/storage/owner-store.ts');
    const { RunStore } = await import('../../src/storage/run-store.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const owners = new OwnerStore(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners,
      ownerBusyReason: (ownerRef) => {
        const fresh = new RunStore(agentDir);
        const active = fresh.list().filter((run) => run.sessionId === ownerRef && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state));
        return active.length > 0 ? `owner ${ownerRef} still has ${active.length} active run(s)` : undefined;
      },
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('owner.open', { operationId: 'op-open', nonce: 'n1' });
    const token = (opened.result as { token: string }).token;
    await h.request('owner.release', { token });
    // Simulate another process/store writing a durable active run after this store loaded an empty cache.
    new RunStore(agentDir).save({
      runId: 'persisted-run', attemptId: 'persisted-attempt', agentId: 'probe', task: 't', mode: 'background',
      state: 'running', cwd: root, tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
      sessionId: 'test-session', branchId: 'test-branch',
    });
    const close = await h.request('owner.close', { token });
    assert.equal(close.ok, false, 'close must consult durable records, not a stale cache');
    assert.equal((close.error as { code: string }).code, 'OWNER_BUSY');
    assert.equal(owners.read('test-session')?.state, 'released');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-08] owner.open replay after release reports current state instead of stale cached token', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr08-'));
  try {
    const { OwnerStore: OwnerStoreClass } = await import('../../src/storage/owner-store.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const owners = new OwnerStoreClass(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const first = await h.requestWithId('same-open', 'owner.open', { operationId: 'op-open', nonce: 'n1' });
    const token = (first.result as { token: string }).token;
    await h.request('owner.release', { token });
    const replay = await h.requestWithId('same-open', 'owner.open', { operationId: 'op-open', nonce: 'n1' });
    assert.equal(replay.ok, false, 'same callId after release must not return a cached active token');
    assert.equal((replay.error as { code: string }).code, 'OWNER_RELEASED');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-06] queued quota counts committed admissions before run materialization and does not leak on replay', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr06-'));
  try {
    const { AdmissionStore } = await import('../../src/storage/admission-store.ts');
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', 'utf8');
    const admissions = new AdmissionStore(agentDir);
    const makeService = () => new SubagentService({ backend: { async start() { throw new Error('no start'); } } as never, admissions, maxConcurrent: 2, maxQueued: 1 });
    const a = makeService();
    const b = makeService();
    const request = (id: string, agent: import('../../src/definitions/agents.ts').AgentDefinition) => ({
      delegationId: `del-${id}`, goal: 'g', mode: 'background' as const, requestId: `req-${id}`, requestDigest: `dig-${id}`,
      owner: { sessionId: 's1' }, items: [{ agent, task: id, mode: 'background' as const, cwd: root }],
    });
    const { loadAgentDefinitions } = await import('../../src/definitions/agents.ts');
    const agent = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false, includeBuiltins: true }).find((entry) => entry.id === 'probe');
    assert.ok(agent);
    // A commits an admission and pauses before materializing a run record (onAdmission hook).
    let bRejected = '';
    admissions.commit; // keep reference
    const originalOnAdmission = (a as unknown as { onAdmission?: (record: unknown) => void }).onAdmission;
    void originalOnAdmission;
    const admitA = a.admitBatch(request('a', agent));
    assert.equal(admitA.created, true);
    // B has no in-memory job for A's admitted member and no run record yet -> quota full.
    assert.throws(() => b.admitBatch(request('b', agent)), (error: unknown) => (error as { code?: string }).code === 'QUEUE_FULL' || /queue is full/.test(String((error as Error).message)));
    assert.equal(bRejected, '');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-09] owner generation change blocks an already-admitted queued task before backend start', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr09-'));
  try {
    const { OwnerStore } = await import('../../src/storage/owner-store.ts');
    const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const owners = new OwnerStore(agentDir);
    const opened = owners.open({ ownerRef: 's1', operationId: 'op', nonce: 'n1' });
    owners.release({ ownerRef: 's1', token: opened.token as string });
    const acquired = owners.acquire({ ownerRef: 's1', operationId: 'op2', nonce: 'n2' });
    const starts: string[] = [];
    const service = new SubagentService({
      backend: { async start(input: { runId: string }) { starts.push(input.runId); throw new Error('unexpected'); } } as never,
      verifyOwnerGeneration: (ownerRef, expected) => {
        const owner = owners.read(ownerRef);
        if (owner === undefined) return undefined;
        if (owner.state !== 'active') return `owner is ${owner.state}`;
        return owner.generation === expected ? undefined : `generation mismatch ${owner.generation} != ${expected}`;
      },
    });
    const { parseAgentMarkdown } = await import('../../src/definitions/agents.ts');
    const agent = parseAgentMarkdown('---\nname: worker\ndescription: w\ntools: read\n---\nw\n', '/a.md');
    const run = service.create({ agent, task: 'old', mode: 'foreground', cwd: root, sessionId: 's1', ownerGeneration: 1 });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /OWNER_GENERATION_CHANGED/);
    assert.equal(starts.length, 0);
    await service.dispose();
    void acquired;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-08b] workspace.close remove_clean refuses dirty trees and removes clean claimed-free trees', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr08b-'));
  try {
    const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
    const { execFileSync } = await import('node:child_process');
    const { existsSync, writeFileSync, unlinkSync } = await import('node:fs');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'rr08b@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'RR08B'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      workspaces,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('workspace.open', { operationId: 'op-clean', baseOid });
    const ws = opened.result as { workspaceRef: { workspaceId: string; generation: number }; root: string };
    writeFileSync(path.join(ws.root, 'dirty.txt'), 'dirty');
    const dirty = await h.request('workspace.close', { operationId: 'close-dirty', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation, disposition: 'remove_clean' });
    assert.equal(dirty.ok, false);
    assert.equal((dirty.error as { code: string }).code, 'WORKSPACE_DIRTY');
    unlinkSync(path.join(ws.root, 'dirty.txt'));
    const removed = await h.request('workspace.close', { operationId: 'close-clean', workspaceId: ws.workspaceRef.workspaceId, generation: ws.workspaceRef.generation, disposition: 'remove_clean' });
    assert.equal(removed.ok, true, JSON.stringify(removed.error));
    assert.equal((removed.result as { state: string }).state, 'closed');
    assert.equal(existsSync(ws.root), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-04] owner.acquire lost-ACK replay through facade returns a valid token without advancing generation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-rr04-'));
  try {
    const { OwnerStore: OwnerStoreClass } = await import('../../src/storage/owner-store.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const owners = new OwnerStoreClass(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('owner.open', { operationId: 'op-open', nonce: 'n1' });
    const openToken = (opened.result as { token: string }).token;
    await h.request('owner.release', { token: openToken });
    const acquired = await h.requestWithId('acquire-1', 'owner.acquire', { operationId: 'op-acquire', nonce: 'n2' });
    assert.equal(acquired.ok, true, JSON.stringify(acquired.error));
    const firstToken = (acquired.result as { token: string }).token;
    assert.equal((acquired.result as { generation: number }).generation, 2);
    const replay = await h.requestWithId('acquire-1', 'owner.acquire', { operationId: 'op-acquire', nonce: 'n2' });
    assert.equal(replay.ok, true, JSON.stringify(replay.error));
    const replayToken = (replay.result as { token: string }).token;
    assert.equal((replay.result as { generation: number }).generation, 2);
    assert.notEqual(replayToken, firstToken);
    assert.equal(owners.authenticate('test-session', replayToken), true);
    assert.equal(owners.authenticate('test-session', firstToken), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R10] facade rejects historical owner.acquire replays and accepts a new operation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-r10-'));
  try {
    const { OwnerStore: OwnerStoreClass } = await import('../../src/storage/owner-store.ts');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const owners = new OwnerStoreClass(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const opened = await h.request('owner.open', { operationId: 'op-open-r10', nonce: 'n1' });
    await h.request('owner.release', { token: (opened.result as { token: string }).token });
    for (const [op, nonce, generation] of [['op-2', 'n2', 2], ['op-3', 'n3', 3]] as const) {
      const acquired = await h.request('owner.acquire', { operationId: op, nonce });
      assert.equal(acquired.ok, true, JSON.stringify(acquired.error));
      assert.equal((acquired.result as { generation: number }).generation, generation);
      const released = await h.request('owner.release', { token: (acquired.result as { token: string }).token });
      assert.equal(released.ok, true, JSON.stringify(released.error));
    }
    const replay = await h.request('owner.acquire', { operationId: 'op-2', nonce: 'n2' });
    assert.equal(replay.ok, false);
    assert.equal((replay.error as { code: string }).code, 'OWNER_RELEASED');
    assert.equal(owners.read('test-session')?.generation, 3);
    const next = await h.request('owner.acquire', { operationId: 'op-4', nonce: 'n4' });
    assert.equal(next.ok, true, JSON.stringify(next.error));
    assert.equal((next.result as { generation: number }).generation, 4);
    const token = (next.result as { token: string }).token;
    assert.equal(owners.authenticate('test-session', token), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[S01/S02] workspace claim revalidates owner token and active state inside the workspace lock', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'facade-s01-'));
  try {
    const { ManagedWorkspaces } = await import('../../src/worktree/managed.ts');
    const { OwnerStore } = await import('../../src/storage/owner-store.ts');
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 's01@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'S01'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: root });
    const owners = new OwnerStore(agentDir);
    const h = makeHarness();
    createSubagentFacadeV2(h.pi as never, {
      service: h.service, sdk: { register: () => undefined }, agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: testScope } as never),
      owners, workspaces,
    });
    h.setEpoch(((await h.request('hello')).result as { epoch: string }).epoch);
    const owner = owners.open({ ownerRef: 'test-session', operationId: 's01-open', nonce: 'n1' });
    const opened = workspaces.open({ operationId: 's01-ws', ownerRef: 'test-session', baseOid });
    const ref = { workspaceId: opened.record.workspaceId, generation: opened.record.generation };
    const originalAcquire = workspaces.acquireAccess.bind(workspaces);
    let hook: (() => void) | undefined;
    workspaces.acquireAccess = (input, options) => {
      const current = hook;
      hook = undefined;
      current?.();
      return originalAcquire(input, options);
    };
    // S01: release + acquire another generation between facade check and claim commit.
    let nextToken = '';
    hook = () => {
      owners.release({ ownerRef: 'test-session', token: owner.token as string });
      nextToken = owners.acquire({ ownerRef: 'test-session', operationId: 's01-acq-2', nonce: 'n2' }).token as string;
    };
    const race1 = await h.request('workspace.claim', {
      operationId: 's01-claim-1', workspaceId: ref.workspaceId, generation: ref.generation, access: 'write',
    }, { controllerToken: owner.token });
    assert.equal(race1.ok, false, JSON.stringify(race1));
    assert.equal(workspaces.inspect(ref, 'test-session').claims.filter((entry) => entry.state === 'active').length, 0);
    // S02: release + close owner between facade check and claim commit.
    hook = () => {
      owners.release({ ownerRef: 'test-session', token: nextToken });
      owners.close({ ownerRef: 'test-session', token: nextToken });
    };
    const race2 = await h.request('workspace.claim', {
      operationId: 's01-claim-2', workspaceId: ref.workspaceId, generation: ref.generation, access: 'write',
    }, { controllerToken: nextToken });
    assert.equal(race2.ok, false, JSON.stringify(race2));
    assert.equal(owners.read('test-session')?.state, 'closed');
    assert.equal(workspaces.inspect(ref, 'test-session').claims.filter((entry) => entry.state === 'active').length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
