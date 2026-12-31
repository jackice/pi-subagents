import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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


test('[H1-04] generic caller schema returns structured data without engineering verdict', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-generic-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const reviewer = parseAgentMarkdown('---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', '/agents/reviewer.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-generic', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-generic', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const schema = { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'], additionalProperties: false };
    faux.setResponses([fauxAssistantMessage('{"answer":42}')]);
    sdk.register('run-g1', ctx, agentDir);
    const valid = await (await sdk.backend.start({ runId: 'run-g1', attemptId: 'attempt-g1', agent: reviewer, task: 'answer', cwd, mode: 'foreground', outputSchema: schema, genericSchema: true })).result;
    assert.equal(valid.error, undefined);
    assert.deepEqual(valid.structured, { answer: 42 });
    assert.equal(valid.verdict, undefined, 'generic execution must not derive a review verdict');

    faux.setResponses([fauxAssistantMessage('{"verdict":"fail","summary":"bad","findings":[]}')]);
    sdk.register('run-g2', ctx, agentDir);
    const verdictLike = await (await sdk.backend.start({
      runId: 'run-g2', attemptId: 'attempt-g2', agent: reviewer, task: 'answer', cwd, mode: 'foreground', genericSchema: true,
      outputSchema: { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'], additionalProperties: true },
    })).result;
    assert.equal(verdictLike.error, undefined);
    assert.deepEqual(verdictLike.structured, { verdict: 'fail', summary: 'bad', findings: [] });
    assert.equal(verdictLike.verdict, undefined, 'valid-looking verdict data stays plain structured data');

    faux.setResponses([fauxAssistantMessage('not json')]);
    sdk.register('run-g3', ctx, agentDir);
    const invalid = await (await sdk.backend.start({ runId: 'run-g3', attemptId: 'attempt-g3', agent: reviewer, task: 'answer', cwd, mode: 'foreground', outputSchema: schema, genericSchema: true })).result;
    assert.match(invalid.error ?? '', /not valid JSON/);
    assert.equal(invalid.structured, undefined);
    sdk.release('run-g1');
    sdk.release('run-g2');
    sdk.release('run-g3');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-04] generic read-only scope allows the canonical root and rejects non-read tools', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-scope-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(path.join(cwd, 'fixture.txt'), 'fixture');
    const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-scope', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-scope', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const tools: string[] = [];
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: path.join(cwd, 'fixture.txt') })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('DONE'),
    ]);
    sdk.register('run-scope', ctx, agentDir);
    const result = await (await sdk.backend.start({
      runId: 'run-scope', attemptId: 'attempt-scope', agent: reader, task: 'read', cwd, mode: 'foreground', genericSchema: true,
      onTool: (name, phase, isError) => { if (phase === 'start') tools.push(name); void isError; },
    })).result;
    assert.equal(result.error, undefined);
    assert.deepEqual(tools, ['read'], 'inside-scope read executes under the guard');

    const writer = parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: read,write\n---\nWrite.\n', '/agents/writer.md');
    sdk.register('run-scope-write', ctx, agentDir);
    await assert.rejects(
      sdk.backend.start({ runId: 'run-scope-write', attemptId: 'attempt-scope-write', agent: writer, task: 'write', cwd, mode: 'foreground', genericSchema: true }),
      /generic read-only delegation cannot use tools/,
    );
    sdk.release('run-scope');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H3-02] managed workspace guard blocks file writes outside allowedRoots', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-ws-'));
  try {
    const cwd = path.join(root, 'work');
    const outside = path.join(root, 'outside');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const writer = parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: write\n---\nWrite.\n', '/agents/writer.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-ws', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-ws', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write', { path: outside, content: 'escaped' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('DONE'),
    ]);
    sdk.register('run-ws', ctx, agentDir);
    const result = await (await sdk.backend.start({
      runId: 'run-ws', attemptId: 'attempt-ws', agent: writer, task: 'write', cwd, mode: 'foreground',
      allowedRoots: [cwd],
    })).result;
    assert.equal(result.error, undefined);
    assert.equal(existsSync(outside), false, 'write outside the managed workspace must be blocked');
    sdk.release('run-ws');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-01] read-only guard matches host path semantics (tilde, @, file URL)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-dr01-'));
  const previousHome = process.env.HOME;
  try {
    const cwd = path.join(root, 'work');
    const outside = path.join(root, 'outside');
    const home = path.join(root, 'home');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(outside, { recursive: true });
    await mkdir(home, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'DR01_OUTSIDE_SECRET', 'utf8');
    await writeFile(path.join(home, 'secret.txt'), 'DR01_HOME_SECRET', 'utf8');
    await writeFile(path.join(cwd, 'inside.txt'), 'DR01_INSIDE', 'utf8');
    process.env.HOME = home;
    const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-dr01', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-dr01', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const read = async (runId: string, target: string) => {
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('read', { path: target })], { stopReason: 'toolUse' }),
        fauxAssistantMessage('DONE'),
      ]);
      sdk.register(runId, ctx, agentDir);
      const handle = await sdk.backend.start({ runId, attemptId: `${runId}-a`, agent: reader, task: 'read', cwd, mode: 'foreground', genericSchema: true, inputPaths: [] });
      const result = await handle.result;
      sdk.release(runId);
      assert.equal(result.error, undefined);
      assert.ok(result.sessionPath);
      return await readFile(result.sessionPath, 'utf8');
    };
    const insideTranscript = await read('dr01-inside', 'inside.txt');
    assert.ok(insideTranscript.includes('DR01_INSIDE'), 'inside read must succeed');
    for (const [runId, target] of [
      ['dr01-tilde', '~/secret.txt'],
      ['dr01-at', '@' + secret],
      ['dr01-url', `file://${secret}`],
      ['dr01-rel', '../outside/secret.txt'],
      ['dr01-dotdot-home', '~/../outside/secret.txt'],
    ] as const) {
      const transcript = await read(runId, target);
      assert.ok(!transcript.includes('DR01_OUTSIDE_SECRET'), `${runId} must not read outside the root`);
      assert.ok(!transcript.includes('DR01_HOME_SECRET'), `${runId} must not expand HOME outside the root`);
    }
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-07] stopReason aborted/length/toolUse never settle as success', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-dr07-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-dr07', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-dr07', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    faux.setResponses([fauxAssistantMessage('{"ok":true}', { stopReason: 'aborted' })]);
    sdk.register('dr07-aborted', ctx, agentDir);
    const aborted = await (await sdk.backend.start({ runId: 'dr07-aborted', attemptId: 'dr07-a1', agent: reader, task: 'answer', cwd, mode: 'foreground', outputSchema: schema })).result;
    assert.notEqual(aborted.error, undefined, 'aborted assistant turn must not succeed even with schema-valid JSON');
    assert.equal(aborted.structured, undefined);
    sdk.release('dr07-aborted');
    faux.setResponses([fauxAssistantMessage('partial', { stopReason: 'length' })]);
    sdk.register('dr07-length', ctx, agentDir);
    const length = await (await sdk.backend.start({ runId: 'dr07-length', attemptId: 'dr07-a3', agent: reader, task: 'answer', cwd, mode: 'foreground' })).result;
    assert.notEqual(length.error, undefined, 'length-truncated turn must not succeed');
    sdk.release('dr07-length');

    faux.setResponses([fauxAssistantMessage('ok', { stopReason: 'stop' })]);
    sdk.register('dr07-stop', ctx, agentDir);
    const stop = await (await sdk.backend.start({ runId: 'dr07-stop', attemptId: 'dr07-a2', agent: reader, task: 'answer', cwd, mode: 'foreground' })).result;
    assert.equal(stop.error, undefined);
    sdk.release('dr07-stop');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[DR-13] capOutput stays within declared byte cap and scales linearly', async () => {
  const { capOutput } = await import('../../src/runtime/sdk-backend.ts');
  const big = '汉'.repeat(200_000);
  const started = Date.now();
  const out = capOutput(big);
  const elapsed = Date.now() - started;
  assert.ok(Buffer.byteLength(out, 'utf8') <= 64 * 1024, `output ${Buffer.byteLength(out, 'utf8')} exceeds 64KiB`);
  assert.ok(elapsed < 2000, `capOutput took ${elapsed}ms`);
  assert.match(out, /truncated at 65536 bytes/);
  assert.equal(capOutput('short').length, 5);
});

test('[RR-01] missing read targets cannot fall back to host name variants outside the root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-rr01-'));
  try {
    const cwd = path.join(root, 'work');
    const outside = path.join(root, 'outside');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(outside, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const sentinel = path.join(outside, 'sentinel.txt');
    await writeFile(sentinel, 'RR01_SENTINEL', 'utf8');
    await symlink(sentinel, path.join(cwd, 'capture\u202FAM.png'));
    await symlink(sentinel, path.join(cwd, 'caf\u00e9'.normalize('NFD')));
    await symlink(sentinel, path.join(cwd, "Capture d\u2019\u00e9cran.png"));
    const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-rr01', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-rr01', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const read = async (runId: string, target: string) => {
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('read', { path: target })], { stopReason: 'toolUse' }),
        fauxAssistantMessage('DONE'),
      ]);
      sdk.register(runId, ctx, agentDir);
      const result = await (await sdk.backend.start({ runId, attemptId: `${runId}-a`, agent: reader, task: 'read', cwd, mode: 'foreground', genericSchema: true })).result;
      sdk.release(runId);
      assert.equal(result.error, undefined);
      assert.ok(result.sessionPath);
      return await readFile(result.sessionPath, 'utf8');
    };
    for (const [runId, target] of [
      ['rr01-ampm', 'capture AM.png'],
      ['rr01-nfd', 'caf\u00e9'],
      ['rr01-apostrophe', "Capture d'\u00e9cran.png"],
    ] as const) {
      const transcript = await read(runId, target);
      assert.ok(!transcript.includes('RR01_SENTINEL'), `${runId} must not use host fallback variants to escape the root`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[RR-02] real SDK pre-session config failures release capacity slots', async () => {
  const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
  const { SubagentService } = await import('../../src/runtime/subagent-service.ts');
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-rr02-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-rr02', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-rr02', 'faux-1');
    assert.ok(model);
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    const capacity = new GlobalCapacity(agentDir, 2);
    const service = new SubagentService({ backend: sdk.backend, capacity, maxConcurrent: 2, agentDir });
    const missingCtx = { model: undefined, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    for (const index of [1, 2]) {
      const run = service.create({ agent: reader, task: `missing-${index}`, mode: 'foreground', cwd }, (created) => sdk.register(created.runId, missingCtx, agentDir));
      const settled = await service.wait(run.runId);
      assert.equal(settled.state, 'failed');
      assert.equal(settled.cleanup, 'confirmed');
      assert.match(settled.error ?? '', /parent model is unavailable/);
      assert.equal(capacity.list().length, 0, 'never-started SDK failure must not leave an unknown slot');
    }
    faux.setResponses([fauxAssistantMessage('RR02_OK')]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const third = service.create({ agent: reader, task: 'ok', mode: 'foreground', cwd }, (created) => sdk.register(created.runId, ctx, agentDir));
    const settled = await service.wait(third.runId);
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.output, 'RR02_OK');
    await service.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
