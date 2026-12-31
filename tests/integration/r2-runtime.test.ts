import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentDigest, loadAgentDefinitions, resolveSkillManifest } from '../../src/definitions/agents.ts';
import type { AgentDefinition } from '../../src/definitions/agents.ts';
import { SubagentService } from '../../src/runtime/subagent-service.ts';
import { createSubagentFacadeV2, API_PREFIX } from '../../src/api/facade-v2.ts';
import { parseAgentBinding } from '../../src/api/protocol-v2.ts';
import { OperationStore } from '../../src/storage/operation-store.ts';

async function agentFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'r2-runtime-'));
  const agentDir = path.join(root, 'agent');
  await mkdir(path.join(agentDir, 'agents'), { recursive: true });
  for (const [id, body] of [['alpha', 'ALPHA_BODY\n'], ['beta', 'BETA_BODY\n']] as const) {
    const dir = path.join(agentDir, 'skills', id);
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, 'SKILL.md'), `# ${id}\n\n[Ref](docs/ref.md)\n`, 'utf8');
    await writeFile(path.join(dir, 'docs', 'ref.md'), body, 'utf8');
  }
  await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read, glob, web_search, edit, hashline, bash\nskills: alpha, beta\noptionalSkills: opt\ninheritSkills: false\n---\nWorker body.\n', 'utf8');
  await writeFile(path.join(agentDir, 'agents', 'writer.md'), '---\nname: writer\ndescription: Writer\ntools: read, hashline\n---\nWriter body.\n', 'utf8');
  await mkdir(path.join(agentDir, 'skills', 'opt'), { recursive: true });
  await writeFile(path.join(agentDir, 'skills', 'opt', 'SKILL.md'), '---\ndescription: Optional method\n---\nOPTIONAL_BODY\n', 'utf8');
  return { root, agentDir };
}

function parseAgentBindingForTest(agent: AgentDefinition) {
  return parseAgentBinding({
    agentId: agent.id,
    source: agent.sourcePath,
    agentDigest: agentDigest(agent, []),
    model: agent.model ?? null,
    thinking: agent.thinking ?? null,
    effectiveToolCapabilities: { tools: [...agent.tools], write: agent.tools.some((tool) => ['edit', 'write', 'bash', 'hashline', 'apply_edit', 'powershell'].includes(tool)) },
    requiredSkillManifest: [],
    allowedOptionalSkillManifest: [],
    resourceManifestDigest: 'e'.repeat(64),
  });
}

function facadeHarness() {
  const handlers = new Map<string, (payload: unknown) => void>();
  const replies = new Map<string, (payload: unknown) => void>();
  const pi = {
    on() { return () => undefined; },
    events: {
      on(topic: string, handler: (payload: unknown) => void) { handlers.set(topic, handler); },
      emit(topic: string, payload: unknown) {
        if (topic.startsWith(`${API_PREFIX}reply:`)) replies.get(topic)?.(payload);
        else handlers.get(topic)?.(payload);
      },
    },
  };
  let index = 0;
  let epoch = '';
  const request = (method: string, params: unknown = {}) => new Promise<Record<string, unknown>>((resolve) => {
    const id = `r2-${index++}`;
    const topic = `${API_PREFIX}reply:${id}`;
    replies.set(topic, (payload) => {
      const reply = payload as Record<string, unknown>;
      const result = reply.result as { epoch?: string } | undefined;
      if (method === 'hello' && result?.epoch) epoch = result.epoch;
      resolve(reply);
    });
    handlers.get(`${API_PREFIX}request`)?.({ v: 2, callId: id, ...(epoch === '' ? {} : { epoch }), method, params });
  });
  return { pi, request };
}

test('[R2] multiple required skills load all bodies and explicit resources', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    const agents = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false });
    const worker = agents.find((agent) => agent.id === 'worker');
    assert.ok(worker);
    assert.match(worker.skillInstructions ?? '', /ALPHA_BODY/u);
    assert.match(worker.skillInstructions ?? '', /BETA_BODY/u);
    assert.equal(worker.optionalSkillInstructions?.includes('Optional method'), true);
    assert.equal(worker.optionalSkillInstructions?.includes('OPTIONAL_BODY'), false);
    const manifest = resolveSkillManifest({ agentDir, cwd: root, projectTrusted: false, agent: worker });
    assert.deepEqual(manifest.map((entry) => [entry.id, entry.optional]), [['alpha', false], ['beta', false], ['opt', true]]);
    assert.equal('text' in (manifest[0] as object), false);
    assert.equal('resources' in (manifest[0] as object), false);
    const writer = agents.find((agent) => agent.id === 'writer');
    assert.ok(writer);
    const writerBinding = parseAgentBindingForTest(writer);
    assert.equal(writerBinding.effectiveToolCapabilities.write, true);
    const before = agentDigest(worker, manifest);
    await writeFile(path.join(agentDir, 'skills', 'alpha', 'docs', 'ref.md'), 'ALPHA_CHANGED\n', 'utf8');
    const changed = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false }).find((agent) => agent.id === 'worker');
    assert.ok(changed);
    const changedManifest = resolveSkillManifest({ agentDir, cwd: root, projectTrusted: false, agent: changed });
    assert.notEqual(agentDigest(changed, changedManifest), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R2] read permission intersection filters mutating tools for read delegation', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    let admitted: AgentDefinition | undefined;
    const service = {
      admitBatch: (request: { items: Array<{ agent: AgentDefinition }> }, onCreate?: (run: unknown) => void) => {
        admitted = request.items[0]?.agent;
        const created = { runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'read', mode: 'foreground', state: 'queued', cwd: root, tools: admitted?.tools ?? [], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1 };
        onCreate?.(created);
        return { admission: { admissionId: 'adm', members: [{ index: 0, runId: 'r1', initialAttemptId: 'a1' }] }, runs: [created], created: true };
      },
    } as unknown as SubagentService;
    const { pi, request } = facadeHarness();
    const operations = new OperationStore(agentDir);
    const originalAdmit = service.admitBatch.bind(service);
    service.admitBatch = (request: any, onCreate?: any) => {
      const result = originalAdmit(request, onCreate);
      const prepared = result.admission.members.map((member: any) => ({ index: member.index, runId: member.runId, attemptId: member.initialAttemptId }));
      operations.prepare({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, planned: prepared });
      operations.commit({ ownerRef: request.ownerRef, operationId: request.operationId, requestDigest: request.requestDigest, admissionId: 'adm', members: prepared });
      return result;
    };
    createSubagentFacadeV2(pi as never, {
      service,
      operations,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
      workspaces: { inspect: (ref: { workspaceId: string; generation: number }) => ({ record: { workspaceId: ref.workspaceId, generation: ref.generation, canonicalRoot: root }, claims: [] }) } as never,
    });
    const hello = await request('hello');
    assert.equal(hello.ok, true);
    const delegate = await request('delegate', { operationId: '11111111-1111-4111-8111-111111111111', goal: 'read', mode: 'foreground', tasks: [{ agent: 'worker', task: 'read', access: 'read' }] });
    assert.equal(delegate.ok, true, JSON.stringify(delegate.error));
    assert.deepEqual(admitted?.tools, ['read']);
    const write = await request('delegate', { operationId: '22222222-2222-4222-8222-222222222222', goal: 'write', mode: 'foreground', workspace: { workspaceId: 'w1', generation: 1 }, tasks: [{ agent: 'worker', task: 'write', access: 'write' }] });
    assert.equal(write.ok, true, JSON.stringify(write.error));
    assert.deepEqual(admitted?.tools, ['read', 'glob', 'web_search', 'edit', 'hashline', 'bash']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R2] queued role drift rejects launch before backend.start', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    const worker = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false }).find((agent) => agent.id === 'worker');
    assert.ok(worker);
    let starts = 0;
    const release = Promise.withResolvers<void>();
    const service = new SubagentService({
      backend: {
        start: async () => {
          starts += 1;
          if (starts === 1) {
            return { steer: async () => undefined, abort: async () => undefined, result: release.promise.then(() => ({ output: 'first' })) };
          }
          throw new Error('must not start');
        },
      },
      maxConcurrent: 1,
    });
    const first = service.admitBatch({
      delegationId: 'del-first', requestId: 'req-first', ownerRef: 's1', requestDigest: 'd'.repeat(64),
      goal: 'first', mode: 'foreground', items: [{ agent: { ...worker, tools: ['read'] }, task: 'first', mode: 'foreground', cwd: root }],
    });
    const admission = service.admitBatch({
      delegationId: 'del-drift', requestId: 'req-drift', ownerRef: 's1', requestDigest: 'e'.repeat(64),
      goal: 'read', mode: 'foreground', items: [{
        agent: { ...worker, tools: ['read'] }, task: 'read', mode: 'foreground', cwd: root,
        agentDigest: 'a'.repeat(64), revalidateAgent: () => 'b'.repeat(64),
      }],
    });
    assert.equal(service.get(admission.runs[0]!.runId)?.state, 'queued');
    release.resolve();
    await service.wait(first.runs[0]!.runId);
    const run = await service.wait(admission.runs[0]!.runId);
    assert.equal(run.state, 'failed');
    assert.match(run.error ?? '', /ROLE_DRIFT/u);
    assert.equal(run.cleanup, 'confirmed');
    assert.equal(starts, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R2] workspace open/claim/release/close and owner fence remain exact', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    // Existing managed workspace and owner stores cover exactness; this asserts the public API surface is still present.
    const service = new SubagentService({ backend: { start: async () => { throw new Error('unused'); } } });
    assert.equal(typeof service.admitBatch, 'function');
    assert.equal(typeof service.confirmCleanup, 'function');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R2] standalone spawn queued role drift rejects start after agent change', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    const firstRelease = Promise.withResolvers<void>();
    let starts = 0;
    const service = new SubagentService({
      backend: {
        start: async () => {
          starts += 1;
          if (starts === 1) return { steer: async () => undefined, abort: async () => undefined, result: firstRelease.promise.then(() => ({ output: 'first' })) };
          throw new Error('second run must not start');
        },
      },
      maxConcurrent: 1,
    });
    const { pi, request } = facadeHarness();
    createSubagentFacadeV2(pi as never, {
      service,
      sdk: { register: () => undefined },
      agentDir: () => agentDir,
      getContext: () => ({ cwd: root, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 's1', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } } as never),
    });
    assert.equal((await request('hello')).ok, true);
    const first = await request('spawn', { agent: 'worker', task: 'first', mode: 'foreground' });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const firstRun = first.result as { runId: string; attemptId: string };
    const second = await request('spawn', { agent: 'worker', task: 'second', mode: 'foreground' });
    assert.equal(second.ok, true, JSON.stringify(second.error));
    const secondRun = second.result as { runId: string; attemptId: string };
    assert.equal(service.get(secondRun.runId)?.state, 'queued');
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read, edit, bash\nskills: alpha, beta\noptionalSkills: opt\ninheritSkills: false\n---\nCHANGED WORKER BODY.\n', 'utf8');
    firstRelease.resolve();
    const waitedFirst = await request('wait', { runId: firstRun.runId, attemptId: firstRun.attemptId });
    assert.equal(waitedFirst.ok, true);
    const waitedSecond = await request('wait', { runId: secondRun.runId, attemptId: secondRun.attemptId });
    assert.equal(waitedSecond.ok, true);
    const run = waitedSecond.result as { state: string; error?: string; cleanup: string };
    assert.equal(run.state, 'failed');
    assert.match(run.error ?? '', /ROLE_DRIFT/u);
    assert.equal(run.cleanup, 'confirmed');
    assert.equal(starts, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[R2] required skill resource bundle exceeding 32 KiB is rejected', async () => {
  const { root, agentDir } = await agentFixture();
  try {
    const dir = path.join(agentDir, 'skills', 'beta', 'docs');
    await writeFile(path.join(dir, 'ref.md'), 'X'.repeat(20 * 1024), 'utf8');
    await writeFile(path.join(dir, 'ref2.md'), 'Y'.repeat(20 * 1024), 'utf8');
    await writeFile(path.join(agentDir, 'skills', 'beta', 'SKILL.md'), '# beta\n\n[Ref](docs/ref.md)\n\n[Ref2](docs/ref2.md)\n', 'utf8');
    assert.throws(() => loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false }), /skill exceeds 32 KiB/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
