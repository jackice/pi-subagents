import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';

const gate = [process.env.PI_APPROVAL_GATE_PATH, path.join(homedir(), '.pi', 'agent', 'npm', 'node_modules', '@jackice', 'pi-approval-gate', 'index.ts'), path.resolve('../pi-approval-gate/index.ts')].find((candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate));
const agent = parseAgentMarkdown('---\nname: shell\ndescription: Runs shell\ntools: bash\n---\nRun one safe shell command.\n', '/agents/shell.md');

test('SDK backend loads the approval gate before allowing bash', { skip: gate === undefined ? 'GATE_FIXTURE_MISSING: set PI_APPROVAL_GATE_PATH or install @jackice/pi-approval-gate' : false }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-gate-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'subagents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    if (gate === undefined) throw new Error('GATE_FIXTURE_MISSING');
    await writeFile(path.join(agentDir, 'subagents', 'settings.json'), JSON.stringify({ approvalGateEntry: gate }), 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-gate-test', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-gate-test', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'printf SDK_GATE_SAFE' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_GATE_DONE'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-gate', ctx, agentDir);
    const toolErrors: Array<{ name: string; isError?: boolean }> = [];
    const handle = await sdk.backend.start({
      runId: 'run-gate',
      attemptId: 'attempt-gate',
      agent,
      task: 'Run the safe command and answer SDK_GATE_DONE.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase, isError) => { if (phase === 'end') toolErrors.push({ name, ...(isError === undefined ? {} : { isError }) }); },
    });
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'SDK_GATE_DONE');
    assert.deepEqual(toolErrors, [{ name: 'bash', isError: false }]);
    sdk.release('run-gate');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('dangerous bash is denied before spawn', { skip: gate === undefined ? 'GATE_FIXTURE_MISSING: set PI_APPROVAL_GATE_PATH or install @jackice/pi-approval-gate' : false }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-gate-danger-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    const canary = path.join(root, 'canary');
    await mkdir(path.join(agentDir, 'subagents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await mkdir(canary, { recursive: true });
    await writeFile(path.join(canary, 'keep.txt'), 'KEEP', 'utf8');
    if (gate === undefined) throw new Error('GATE_FIXTURE_MISSING');
    await writeFile(path.join(agentDir, 'subagents', 'settings.json'), JSON.stringify({ approvalGateEntry: gate }), 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-gate-danger', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-gate-danger', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('bash', { command: `rm -rf ${canary}` })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_GATE_DENIED'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-gate-danger', ctx, agentDir);
    const toolErrors: Array<{ name: string; isError?: boolean }> = [];
    const handle = await sdk.backend.start({
      runId: 'run-gate-danger',
      attemptId: 'attempt-gate-danger',
      agent,
      task: 'Attempt the destructive command.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase, isError) => { if (phase === 'end') toolErrors.push({ name, ...(isError === undefined ? {} : { isError }) }); },
    });
    await handle.result;
    assert.equal(toolErrors[0]?.isError, true);
    assert.equal(existsSync(path.join(canary, 'keep.txt')), true);
    sdk.release('run-gate-danger');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('uv guard blocks pip before spawn', { skip: gate === undefined ? 'GATE_FIXTURE_MISSING: set PI_APPROVAL_GATE_PATH or install @jackice/pi-approval-gate' : false }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-gate-uv-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'subagents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    if (gate === undefined) throw new Error('GATE_FIXTURE_MISSING');
    await writeFile(path.join(agentDir, 'subagents', 'settings.json'), JSON.stringify({ approvalGateEntry: gate }), 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-gate-uv', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-gate-uv', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'pip install definitely-not-a-package' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_GATE_UV'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime, settings: { approvalGate: { guard: 'uv' } } });
    sdk.register('run-gate-uv', ctx, agentDir);
    const toolErrors: Array<{ name: string; isError?: boolean }> = [];
    const handle = await sdk.backend.start({
      runId: 'run-gate-uv',
      attemptId: 'attempt-gate-uv',
      agent,
      task: 'Attempt pip install.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase, isError) => { if (phase === 'end') toolErrors.push({ name, ...(isError === undefined ? {} : { isError }) }); },
    });
    await handle.result;
    assert.equal(toolErrors[0]?.isError, true);
    sdk.release('run-gate-uv');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('unparsed command substitution is denied before spawn', { skip: gate === undefined ? 'GATE_FIXTURE_MISSING: set PI_APPROVAL_GATE_PATH or install @jackice/pi-approval-gate' : false }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-gate-unknown-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    const canary = path.join(root, 'canary');
    await mkdir(path.join(agentDir, 'subagents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await mkdir(canary, { recursive: true });
    await writeFile(path.join(canary, 'keep.txt'), 'KEEP', 'utf8');
    if (gate === undefined) throw new Error('GATE_FIXTURE_MISSING');
    await writeFile(path.join(agentDir, 'subagents', 'settings.json'), JSON.stringify({ approvalGateEntry: gate }), 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-gate-unknown', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-gate-unknown', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('bash', { command: `echo "$(rm -rf ${canary})"` })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_GATE_UNKNOWN'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-gate-unknown', ctx, agentDir);
    const toolErrors: Array<{ name: string; isError?: boolean }> = [];
    const handle = await sdk.backend.start({
      runId: 'run-gate-unknown',
      attemptId: 'attempt-gate-unknown',
      agent,
      task: 'Attempt command substitution.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase, isError) => { if (phase === 'end') toolErrors.push({ name, ...(isError === undefined ? {} : { isError }) }); },
    });
    await handle.result;
    assert.equal(toolErrors[0]?.isError, true);
    assert.equal(existsSync(path.join(canary, 'keep.txt')), true);
    sdk.release('run-gate-unknown');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
