import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { createSubagentFacadeV2, API_PREFIX } from '../src/api/facade-v2.ts';
import { createSdkRunBackend } from '../src/runtime/sdk-backend.ts';
import { SubagentService } from '../src/runtime/subagent-service.ts';
import { AdmissionStore } from '../src/storage/admission-store.ts';
import { OperationStore } from '../src/storage/operation-store.ts';

const protocol = await import(pathToFileURL(path.resolve('bundle/protocol-v2.js')).href);

const root = await mkdtemp(path.join(tmpdir(), 'r2-packed-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
const results = {};
try {
  await mkdir(path.join(agentDir, 'agents'), { recursive: true });
  await mkdir(cwd, { recursive: true });
  for (const [id, body] of [['alpha', 'ALPHA_BODY\n'], ['beta', 'BETA_BODY\n']]) {
    const dir = path.join(agentDir, 'skills', id);
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, 'SKILL.md'), `# ${id}\n\n[Ref](docs/ref.md)\n`, 'utf8');
    await writeFile(path.join(dir, 'docs', 'ref.md'), body, 'utf8');
  }
  await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read, glob, web_search, edit\nskills: alpha, beta\ninheritSkills: false\n---\nWorker body.\n', 'utf8');
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'r2-faux', api: 'faux', models: [{ id: 'r2-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('r2-faux', 'r2-1');
  assert.ok(model);
  let captured;
  faux.setResponses([
    (context) => { captured = context; return fauxAssistantMessage('R2_PACKED_OK'); },
    (context) => { captured = context; return fauxAssistantMessage('R2_PACKED_OK_2'); },
  ]);
  const sdk = createSdkRunBackend({ modelRuntime: runtime });
  const admissions = new AdmissionStore(agentDir);
  const operations = new OperationStore(agentDir);
  const service = new SubagentService({
    backend: sdk.backend,
    admissions,
    operations,
    agentDir,
    maxConcurrent: 2,
  });
  const handlers = new Map();
  const replies = new Map();
  const pi = {
    on() { return () => undefined; },
    events: {
      on(topic, handler) { handlers.set(topic, handler); },
      emit(topic, payload) {
        if (topic.startsWith(`${API_PREFIX}reply:`)) replies.get(topic)?.(payload);
        else handlers.get(topic)?.(payload);
      },
    },
  };
  let index = 0;
  let epoch = '';
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = `r2-packed-${index++}`;
    replies.set(`${API_PREFIX}reply:${id}`, (payload) => {
      if (method === 'hello' && payload?.result?.epoch) epoch = payload.result.epoch;
      resolve(payload);
    });
    handlers.get(`${API_PREFIX}request`)({ v: 2, callId: id, ...(epoch === '' ? {} : { epoch }), method, params });
  });
  const ctx = {
    model,
    thinkingLevel: 'off',
    cwd,
    isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => 'r2-session', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] },
  };
  createSubagentFacadeV2(pi, {
    service,
    sdk,
    operations,
    admissions,
    agentDir: () => agentDir,
    getContext: () => ctx,
  });
  assert.equal((await request('hello')).ok, true);
  const listed = await request('listAgents', { id: 'worker' });
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  const binding = protocol.parseAgentBinding(listed.result[0]);
  assert.equal(binding.agentId, 'worker');
  assert.deepEqual(binding.requiredSkillManifest.map((entry) => entry.id), ['alpha', 'beta']);
  assert.equal('text' in listed.result[0].requiredSkillManifest[0], false);
  assert.equal('resources' in listed.result[0].requiredSkillManifest[0], false);
  results.agentBinding = true;

  const operationId = '11111111-1111-4111-8111-111111111111';
  const delegateParams = {
    operationId,
    goal: 'packed read delegation',
    mode: 'foreground',
    tasks: [{ agent: 'worker', task: 'read only', access: 'read', expectedAgentDigest: binding.agentDigest }],
  };
  protocol.parseDelegateRequest(delegateParams);
  const first = await request('delegate', delegateParams);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  const second = await request('delegate', delegateParams);
  assert.equal(second.ok, true, JSON.stringify(second.error));
  const receipt = protocol.parseReceipt(first.result.receipt);
  assert.deepEqual(second.result.receipt, first.result.receipt);
  const waited = await request('wait', { runId: receipt.members[0].ref.runId, attemptId: receipt.members[0].ref.attemptId });
  assert.equal(waited.ok, true, JSON.stringify(waited.error));
  const run = waited.result;
  assert.equal(run.state, 'succeeded', run.error);
  assert.equal(run.output, 'R2_PACKED_OK');
  assert.deepEqual(run.tools, ['read']);
  const capturedText = JSON.stringify(captured);
  assert.match(capturedText, /ALPHA_BODY/u);
  assert.match(capturedText, /BETA_BODY/u);
  results.delegateAndPayload = true;
  results.duplicateReplay = true;
  results.readPermissionIntersection = true;

  const found = await request('getByOperation', { operationId });
  assert.equal(found.ok, true);
  assert.equal(found.result.state, 'found');
  assert.deepEqual(found.result.receipt, first.result.receipt);
  results.operationLookup = true;

  const main = await request('delegate', {
    operationId: '22222222-2222-4222-8222-222222222222', goal: 'main', mode: 'foreground',
    tasks: [{ agent: 'main', task: 'should not spawn', access: 'read' }],
  });
  assert.equal(main.ok, false);
  assert.equal(main.error.code, 'AGENT_NOT_FOUND');
  results.mainNotSpawned = true;

  const drift = await request('delegate', {
    operationId: '33333333-3333-4333-8333-333333333333', goal: 'drift', mode: 'foreground',
    tasks: [{ agent: 'worker', task: 'read', access: 'read', expectedAgentDigest: 'b'.repeat(64) }],
  });
  assert.equal(drift.ok, false);
  assert.equal(drift.error.code, 'CONFLICT');
  results.roleDriftAdmissionRejected = true;
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ allPassed: true, results }, null, 2));
