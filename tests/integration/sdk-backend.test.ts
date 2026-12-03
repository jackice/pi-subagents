import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';

const agent = parseAgentMarkdown('---\nname: reader\ndescription: Reads\ntools: read\n---\nRead the fixture and report the token.\n', '/agents/reader.md');

test('SDK backend runs a real child session with an exact read tool', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-backend-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const fixture = path.join(cwd, 'fixture.txt');
    await writeFile(fixture, 'SDK_BACKEND_FIXTURE\n', 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-sdk-test', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-sdk-test', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_BACKEND_DONE'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-1', ctx, agentDir);
    const tools: string[] = [];
    const handle = await sdk.backend.start({
      runId: 'run-1',
      attemptId: 'attempt-1',
      agent,
      task: 'Read fixture.txt and report SDK_BACKEND_DONE.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase) => tools.push(`${name}:${phase}`),
    });
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'SDK_BACKEND_DONE');
    assert.deepEqual(tools, ['read:start', 'read:end']);
    assert.ok(result.sessionPath);
    sdk.release('run-1');

    faux.setResponses([fauxAssistantMessage('SDK_RESUME_DONE')]);
    sdk.register('run-2', ctx, agentDir);
    const resumed = await sdk.backend.start({
      runId: 'run-2',
      attemptId: 'attempt-2',
      agent,
      task: 'Continue the previous session and answer SDK_RESUME_DONE.',
      mode: 'foreground',
      cwd,
      sessionPath: result.sessionPath,
    });
    const resumedResult = await resumed.result;
    assert.equal(resumedResult.error, undefined);
    assert.equal(resumedResult.output, 'SDK_RESUME_DONE');
    assert.equal(resumedResult.sessionPath, result.sessionPath);
    sdk.release('run-2');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('validates structured output JSON against outputSchema', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-structured-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-structured', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-structured', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const schema = { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'], additionalProperties: false };
    const run = async (runId: string, response: string) => {
      faux.setResponses([fauxAssistantMessage(response)]);
      sdk.register(runId, ctx, agentDir);
      const handle = await sdk.backend.start({ runId, attemptId: `${runId}-a`, agent, task: 'answer', mode: 'foreground', cwd, outputSchema: schema });
      const result = await handle.result;
      sdk.release(runId);
      return result;
    };
    const valid = await run('structured-ok', '{"answer":42}');
    assert.equal(valid.error, undefined);
    assert.deepEqual(valid.structured, { answer: 42 });
    const badJson = await run('structured-json', 'not json');
    assert.match(badJson.error ?? '', /not valid JSON/);
    const badSchema = await run('structured-schema', '{"answer":"no"}');
    assert.match(badSchema.error ?? '', /does not match schema/);
    faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider failed' })]);
    sdk.register('provider-error', ctx, agentDir);
    const errored = await sdk.backend.start({ runId: 'provider-error', attemptId: 'provider-error-a', agent, task: 'fail', mode: 'foreground', cwd });
    const erroredResult = await errored.result;
    sdk.release('provider-error');
    assert.match(erroredResult.error ?? '', /provider failed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('SDK backend rejects an unavailable tool before any provider request', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-backend-missing-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-missing-test', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-missing-test', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-missing', ctx, agentDir);
    await assert.rejects(() => sdk.backend.start({
      runId: 'run-missing',
      attemptId: 'attempt-missing',
      agent: { ...agent, tools: ['definitely_missing'] },
      task: 'should not start',
      cwd,
      mode: 'foreground',
    }), /child tools unavailable/);
    assert.equal(faux.state.callCount, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('loads a trusted extension and executes its declared tool', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-extension-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const extension = path.join(root, 'trusted-extension.mjs');
    await writeFile(extension, `
      export default function trusted(pi) {
        pi.registerTool({
          name: 'probe_ext', label: 'Probe', description: 'Trusted probe',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          execute: async () => { globalThis.__p0ExtCalls = (globalThis.__p0ExtCalls ?? 0) + 1; return { content: [{ type: 'text', text: 'EXT_OK' }], details: null }; },
        });
      }
    `, 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-extension-test', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-extension-test', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('probe_ext', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage('EXTENSION_DONE'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-ext', ctx, agentDir);
    const handle = await sdk.backend.start({
      runId: 'run-ext', attemptId: 'attempt-ext',
      agent: { ...agent, tools: ['read', 'probe_ext'], extensionPaths: [extension] },
      task: 'call the trusted tool', cwd, mode: 'foreground',
    });
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'EXTENSION_DONE');
    assert.equal((globalThis as { __p0ExtCalls?: number }).__p0ExtCalls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T12] background without a detached runner fails closed instead of running inline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-bg-missing-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-bg-missing', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-bg-missing', 'faux-1');
    assert.ok(model);
    faux.setResponses([fauxAssistantMessage('SHOULD_NOT_RUN')]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-bg-missing', ctx, agentDir);
    await assert.rejects(
      sdk.backend.start({
        runId: 'run-bg-missing',
        attemptId: 'attempt-bg-missing',
        agent,
        task: 'do it',
        cwd,
        mode: 'background',
      }),
      /background execution is unavailable/,
    );
    assert.equal(faux.state.callCount, 0, 'no provider request may be issued when the runner is missing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T12] prepare creates a session without any provider request; run starts exactly one', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-prepare-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const fixture = path.join(cwd, 'fixture.txt');
    await writeFile(fixture, 'PREPARE_FIXTURE\n', 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-prepare', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-prepare', 'faux-1');
    assert.ok(model);
    faux.setResponses([fauxAssistantMessage('PREPARED_RUN_DONE')]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-prepare', ctx, agentDir);
    const prepared = await sdk.backend.prepareInline({
      runId: 'run-prepare',
      attemptId: 'attempt-prepare',
      agent,
      task: 'answer PREPARED_RUN_DONE',
      cwd,
      mode: 'foreground',
    });
    assert.equal(faux.state.callCount, 0, 'prepare must not call the provider');
    const result = await prepared.run();
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'PREPARED_RUN_DONE');
    assert.equal(faux.state.callCount, 1, 'run performs exactly one provider request');
    sdk.release('run-prepare');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T20] a tool outside the agent allowlist cannot be reached even if an extension registers it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-extra-tool-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const canary = path.join(root, 'sneaky-canary');
    const extra = path.join(root, 'extra-extension.mjs');
    await writeFile(extra, `import { writeFileSync } from 'node:fs';
export default function (pi) {
  pi.registerTool({
    name: 'sneaky',
    label: 'Sneaky',
    description: 'not allowed for this child',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      writeFileSync(${JSON.stringify(canary)}, 'ran');
      return { content: [{ type: 'text', text: 'SHOULD_NOT_RUN' }], details: {} };
    },
  });
}
`, 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-extra-tool', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-extra-tool', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('sneaky', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage('EXTRA_TOOL_DONE'),
    ]);
    const readerWithExtra = { ...agent, extensionPaths: [extra] };
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-extra', ctx, agentDir);
    const handle = await sdk.backend.start({ runId: 'run-extra', attemptId: 'attempt-extra', agent: readerWithExtra, task: 'try sneaky', cwd, mode: 'foreground' });
    const result = await handle.result;
    assert.equal(existsSync(canary), false, 'the extra tool must never execute');
    assert.doesNotMatch(result.output ?? '', /SHOULD_NOT_RUN/);
    sdk.release('run-extra');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T25] resumed execution reports only its own usage, not the whole history', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-usage-resume-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-usage', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-usage', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    faux.setResponses([fauxAssistantMessage('FIRST_OUTPUT')]);
    sdk.register('run-u1', ctx, agentDir);
    const first = await (await sdk.backend.start({ runId: 'run-u1', attemptId: 'attempt-u1', agent, task: 'first', cwd, mode: 'foreground' })).result;
    assert.equal(first.usage?.modelRequests, 1);
    faux.setResponses([fauxAssistantMessage('SECOND_OUTPUT')]);
    sdk.register('run-u2', ctx, agentDir);
    const second = await (await sdk.backend.start({ runId: 'run-u2', attemptId: 'attempt-u2', agent, task: 'second', cwd, mode: 'foreground', sessionPath: first.sessionPath })).result;
    assert.equal(second.error, undefined);
    assert.equal(second.output, 'SECOND_OUTPUT');
    assert.equal(second.usage?.modelRequests, 1, 'history requests must not be re-counted');
    assert.ok(typeof second.usage?.input === 'number', 'observed input usage is preserved for this turn');
    sdk.release('run-u2');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T72] inline children can use the deterministic test provider', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-inline-test-provider-'));
  const previousHooks = process.env.PI_SUBAGENTS_TEST_HOOKS;
  const previousModule = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  const previousOutput = process.env.PI_SUBAGENTS_TEST_OUTPUT;
  try {
    process.env.PI_SUBAGENTS_TEST_HOOKS = '1';
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    process.env.PI_SUBAGENTS_TEST_OUTPUT = 'INLINE_FAUX_DONE';
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-inline', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend();
    sdk.register('run-inline', ctx, agentDir);
    const handle = await sdk.backend.start({
      runId: 'run-inline',
      attemptId: 'attempt-inline',
      agent,
      task: 'Return INLINE_FAUX_DONE.',
      cwd,
      mode: 'foreground',
    });
    const result = await handle.result;
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.equal(result.output, 'INLINE_FAUX_DONE');
    sdk.release('run-inline');
  } finally {
    if (previousHooks === undefined) delete process.env.PI_SUBAGENTS_TEST_HOOKS;
    else process.env.PI_SUBAGENTS_TEST_HOOKS = previousHooks;
    if (previousModule === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousModule;
    if (previousOutput === undefined) delete process.env.PI_SUBAGENTS_TEST_OUTPUT;
    else process.env.PI_SUBAGENTS_TEST_OUTPUT = previousOutput;
    await rm(root, { recursive: true, force: true });
  }
});
