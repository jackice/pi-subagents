import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { agentDigest, loadAgentDefinitions, resolveSkillManifest } from '../../../../src/definitions/agents.ts';
import { createSdkRunBackend } from '../../../../src/runtime/sdk-backend.ts';
import { SubagentService } from '../../../../src/runtime/subagent-service.ts';
import { createSubagentFacadeV2, API_PREFIX } from '../../../../src/api/facade-v2.ts';
import { parseAgentBinding, parseDelegateRequest, parseReceipt } from '../../../../src/api/protocol-v2.ts';
import { AdmissionStore } from '../../../../src/storage/admission-store.ts';
import { OperationStore } from '../../../../src/storage/operation-store.ts';

const result = { probe: 'H2-packed-skills', generatedAt: new Date().toISOString(), checks: {} };
const write = (file, content) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, content); };
const root = mkdtempSync(path.join(tmpdir(), 'v311-h2-packed-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
try {
  write(path.join(cwd, 'fixture.txt'), 'H2_FIXTURE_FILE\n');
  for (const [id, body] of [['alpha', 'ALPHA_BODY\n'], ['beta', 'BETA_BODY\n']]) {
    const dir = path.join(agentDir, 'skills', id);
    write(path.join(dir, 'SKILL.md'), `# ${id}\n\n[Ref](docs/ref.md)\n`);
    write(path.join(dir, 'docs', 'ref.md'), body);
  }
  write(path.join(agentDir, 'skills', 'opt-present', 'SKILL.md'), '---\ndescription: Optional method\n---\nOPTIONAL_BODY_SHOULD_NOT_BE_INJECTED\n');
  write(path.join(agentDir, 'skills', 'catalog-extra', 'SKILL.md'), '---\nname: catalog-extra\ndescription: Inherited catalog description\n---\nInherited catalog body.\n');
  write(path.join(agentDir, 'agents', 'worker.md'), `---\nname: worker\ndescription: Worker\ntools: read, glob, web_search, edit, write\nskills: alpha, beta\noptionalSkills: opt-present, opt-missing\n---\nWorker body.\n`);
  write(path.join(cwd, 'fixture.txt'), 'H2_FIXTURE_FILE\n');

  const agents = loadAgentDefinitions({ agentDir, cwd, projectTrusted: true });
  const worker = agents.find((entry) => entry.id === 'worker');
  assert.ok(worker);
  const manifestBefore = resolveSkillManifest({ agentDir, cwd, projectTrusted: true, agent: worker });
  const oldAgentDigest = agentDigest(worker, manifestBefore);
  result.checks.resolver = {
    inheritSkillsDefaultTrue: worker.context.inheritSkills === true,
    optionalMissingDiagnostic: worker.skillDiagnostics?.includes('optional skill not found: opt-missing') === true,
    requiredManifest: manifestBefore.filter((entry) => !entry.optional).map((entry) => entry.id),
    optionalManifest: manifestBefore.filter((entry) => entry.optional).map((entry) => entry.id),
    manifestNoText: manifestBefore.every((entry) => !('text' in entry) && !('resources' in entry)),
    inheritedCatalogHasExtra: (worker.inheritedSkills ?? '').includes('catalog-extra: Inherited catalog description'),
    requiredPayloadHasAlphaResource: (worker.skillInstructions ?? '').includes('ALPHA_BODY'),
    optionalPayloadHasDescription: (worker.optionalSkillInstructions ?? '').includes('Optional method'),
    optionalPayloadOmitsBody: !(worker.optionalSkillInstructions ?? '').includes('OPTIONAL_BODY_SHOULD_NOT_BE_INJECTED'),
  };

  write(path.join(agentDir, 'skills', 'alpha', 'docs', 'ref.md'), 'ALPHA_CHANGED\n');
  const workerChanged = loadAgentDefinitions({ agentDir, cwd, projectTrusted: true }).find((entry) => entry.id === 'worker');
  assert.ok(workerChanged);
  const manifestAfter = resolveSkillManifest({ agentDir, cwd, projectTrusted: true, agent: workerChanged });
  result.checks.drift = {
    digestChanged: manifestBefore[0]?.digest !== manifestAfter[0]?.digest,
    before: manifestBefore[0]?.digest,
    after: manifestAfter[0]?.digest,
  };
  // Restore alpha for child payload assertions.
  write(path.join(agentDir, 'skills', 'alpha', 'docs', 'ref.md'), 'ALPHA_BODY\n');

  const missingRoot = path.join(root, 'missing-agent');
  write(path.join(missingRoot, 'agent', 'agents', 'bad.md'), '---\nname: bad\ndescription: Bad\ntools: read\nskills: missing-required\n---\nBad.\n');
  let missingError = '';
  try { loadAgentDefinitions({ agentDir: path.join(missingRoot, 'agent'), cwd, projectTrusted: false }); } catch (error) { missingError = error instanceof Error ? error.message : String(error); }
  result.checks.missingRequiredRejected = /required skill not found/u.test(missingError);

  // Packed real SDK child session with faux provider; capture provider payload and tool records.
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'h2-faux', api: 'faux', models: [{ id: 'h2-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('h2-faux', 'h2-1');
  assert.ok(model);
  let captured;
  let capturedFinal;
  faux.setResponses([
    (context) => { captured = context; return fauxAssistantMessage([fauxToolCall('read', { path: path.join(cwd, 'fixture.txt') })], { stopReason: 'toolUse' }); },
    (context) => { capturedFinal = context; return fauxAssistantMessage('H2_PACKED_DONE'); },
  ]);
  const sdk = createSdkRunBackend({ modelRuntime: runtime });
  const admissions = new AdmissionStore(agentDir);
  const operations = new OperationStore(agentDir);
  const service = new SubagentService({ backend: sdk.backend, admissions, operations, agentDir, maxConcurrent: 2 });
  const handlers = new Map(); const replies = new Map();
  const pi = {
    on() { return () => undefined; },
    events: { on(topic, handler) { handlers.set(topic, handler); }, emit(topic, payload) { if (topic.startsWith(`${API_PREFIX}reply:`)) replies.get(topic)?.(payload); else handlers.get(topic)?.(payload); } },
  };
  let index = 0; let epoch = '';
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = `h2-packed-${index++}`;
    replies.set(`${API_PREFIX}reply:${id}`, (payload) => { if (method === 'hello' && payload?.result?.epoch) epoch = payload.result.epoch; resolve(payload); });
    handlers.get(`${API_PREFIX}request`)({ v: 2, callId: id, ...(epoch === '' ? {} : { epoch }), method, params });
  });
  const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false, sessionManager: { getSessionId: () => 'h2-session', getLeafId: () => 'leaf', getBranch: () => [{ id: 'leaf' }] } };
  createSubagentFacadeV2(pi, { service, sdk, operations, admissions, agentDir: () => agentDir, getContext: () => ctx });
  assert.equal((await request('hello')).ok, true);
  const listed = await request('listAgents', { id: 'worker' });
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  const binding = parseAgentBinding(listed.result[0]);
  assert.equal(binding.skillDiagnostics?.includes('optional skill not found: opt-missing'), true);
  result.checks.bindingDiagnostics = binding.skillDiagnostics;
  assert.deepEqual(binding.requiredSkillManifest.map((entry) => entry.id), ['alpha', 'beta']);
  assert.deepEqual(binding.allowedOptionalSkillManifest.map((entry) => entry.id), ['opt-present']);
  const operationId = '11111111-1111-4111-8111-111111111111';
  const delegateParams = { operationId, goal: 'H2 packed child skill payload', mode: 'foreground', tasks: [{ agent: 'worker', task: 'Read fixture.txt and finish.', access: 'read', expectedAgentDigest: binding.agentDigest }] };
  parseDelegateRequest(delegateParams);
  const first = await request('delegate', delegateParams);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  const receipt = parseReceipt(first.result.receipt);
  const waited = await request('wait', { runId: receipt.members[0].ref.runId, attemptId: receipt.members[0].ref.attemptId });
  assert.equal(waited.ok, true, JSON.stringify(waited.error));
  const run = waited.result;
  const capturedText = JSON.stringify(captured);
  const capturedFinalText = JSON.stringify(capturedFinal);
  result.checks.packedChild = {
    state: run.state,
    output: run.output,
    tools: run.tools,
    readReceivedFixture: capturedFinalText.includes('H2_FIXTURE_FILE'),
    payloadHasAlphaResource: capturedText.includes('ALPHA_BODY'),
    payloadHasBetaResource: capturedText.includes('BETA_BODY'),
    payloadHasOptionalDescription: capturedText.includes('Optional method'),
    payloadOmitsOptionalBody: !capturedText.includes('OPTIONAL_BODY_SHOULD_NOT_BE_INJECTED'),
    payloadHasInheritedCatalog: capturedText.includes('catalog-extra: Inherited catalog description'),
    writeEditExcludedFromPayload: !/"name":"(?:edit|write)"/u.test(capturedText),
    readToolRecorded: Array.isArray(run.tools) && run.tools.includes('read'),
  };
  // Resource changes after listAgents must make the old binding digest stale.
  write(path.join(agentDir, 'skills', 'alpha', 'docs', 'ref.md'), 'ALPHA_CHANGED_AFTER_BINDING\n');
  result.checks.driftAdmissionRejected = oldAgentDigest === binding.agentDigest;
  const drift = await request('delegate', { operationId: '22222222-2222-4222-8222-222222222222', goal: 'drift', mode: 'foreground', tasks: [{ agent: 'worker', task: 'x', access: 'read', expectedAgentDigest: binding.agentDigest }] });
  result.checks.driftAdmissionRejected = result.checks.driftAdmissionRejected && drift.ok === false && drift.error?.code === 'CONFLICT';
  result.checks.oldDigest = binding.agentDigest;

  // Q05 host Plan guard blocks child dispatch (pi-workflow current local bundle).
  const bundlePath = '/Users/jackice/dev/src/github.com/jackice/pi-workflow/bundle/index.js';
  if (existsSync(bundlePath)) {
    const extension = (await import(pathToFileURL(bundlePath).href)).default;
    const hHandlers = new Map(); let commandHandler;
    const activeTools = ['read', 'write', 'edit', 'bash', 'task', 'debug'];
    const hPi = { on(name, handler) { hHandlers.set(name, handler); return () => undefined; }, registerCommand(_n, opts) { commandHandler = opts.handler; }, registerTool() {}, getActiveTools() { return [...activeTools]; }, setActiveTools(names) { activeTools.splice(0, activeTools.length, ...names); }, events: { emit() {}, on() { return () => undefined; } } };
    extension(hPi);
    const planCtx = { cwd, hasUI: true, isProjectTrusted: () => true, sessionManager: { getSessionId: () => 'h2-plan', getLeafId: () => 'leaf' }, ui: { notify() {}, setStatus() {} } };
    await hHandlers.get('session_start')?.({}, planCtx);
    await commandHandler('plan on', planCtx);
    hHandlers.get('input')?.({ source: 'rpc', text: 'delegate under plan' }, planCtx);
    await hHandlers.get('before_agent_start')?.({ messageType: 'user', systemPrompt: 'BASE' }, planCtx);
    result.checks.planGuard = {
      taskBlocked: hHandlers.get('tool_call')?.({ toolName: 'task', input: {} }, planCtx)?.block === true,
      bashBlocked: hHandlers.get('tool_call')?.({ toolName: 'bash', input: {} }, planCtx)?.block === true,
      writeBlocked: hHandlers.get('tool_call')?.({ toolName: 'write', input: {} }, planCtx)?.block === true,
      readAllowed: hHandlers.get('tool_call')?.({ toolName: 'read', input: {} }, planCtx) === undefined,
    };
  }

  const c = result.checks;
  const pass = c.resolver.inheritSkillsDefaultTrue
    && c.resolver.optionalMissingDiagnostic
    && c.resolver.requiredManifest.join(',') === 'alpha,beta'
    && c.resolver.optionalManifest.join(',') === 'opt-present'
    && c.resolver.manifestNoText
    && c.resolver.inheritedCatalogHasExtra
    && c.resolver.requiredPayloadHasAlphaResource
    && c.resolver.optionalPayloadHasDescription
    && c.resolver.optionalPayloadOmitsBody
    && c.drift.digestChanged
    && c.missingRequiredRejected
    && c.packedChild.state === 'succeeded'
    && c.packedChild.output === 'H2_PACKED_DONE'
    && c.packedChild.readReceivedFixture
    && c.packedChild.payloadHasAlphaResource
    && c.packedChild.payloadHasBetaResource
    && c.packedChild.payloadHasOptionalDescription
    && c.packedChild.payloadOmitsOptionalBody
    && c.packedChild.payloadHasInheritedCatalog
    && c.packedChild.writeEditExcludedFromPayload
    && c.packedChild.readToolRecorded
    && c.driftAdmissionRejected
    && c.planGuard?.taskBlocked === true
    && c.planGuard?.bashBlocked === true
    && c.planGuard?.writeBlocked === true
    && c.planGuard?.readAllowed === true;
  result.verdict = pass ? 'PASS' : 'FAIL';
} finally {
  rmSync(root, { recursive: true, force: true });
}
const out = process.argv[2];
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
