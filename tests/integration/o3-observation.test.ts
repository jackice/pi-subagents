import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, type AssistantMessage } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';
import { readAttemptTranscript } from '../../src/observation/attempt-transcript.ts';
import { readObservationFile } from '../../src/observation/observation-file.ts';
import type { ObservationBinding } from '../../src/runtime/subagent-service.ts';

const agent = parseAgentMarkdown('---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', '/agents/probe.md');

function readOptions(binding: ObservationBinding, agentDir: string) {
  return {
    sessionPath: binding.sessionPath,
    agentDir,
    ...(binding.startAnchor === undefined ? {} : { startAnchor: binding.startAnchor }),
    ...(binding.genesis === true ? { genesis: true } : {}),
    ...(binding.endAnchor === undefined ? {} : { endAnchor: binding.endAnchor }),
    ...(binding.currentAnchor === undefined ? {} : { currentAnchor: binding.currentAnchor }),
    ...(binding.nativeSessionId === undefined ? {} : { nativeSessionId: binding.nativeSessionId }),
  };
}

async function foreground(response: AssistantMessage) {
  const root = await mkdtemp(path.join(tmpdir(), 'o3-foreground-'));
  const cwd = path.join(root, 'work');
  const agentDir = path.join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'faux-o3', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  faux.setResponses([response]);
  const model = runtime.getModel('faux-o3', 'faux-1');
  assert.ok(model);
  const ctx = { model, modelRegistry: new ModelRegistry(runtime), thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
  const backend = createSdkRunBackend({ modelRuntime: runtime });
  backend.register('run-o3', ctx, agentDir);
  const observations: ObservationBinding[] = [];
  const handle = await backend.backend.start({
    runId: 'run-o3', attemptId: 'attempt-o3', agent, task: 'text only', mode: 'foreground', cwd,
    onObservation: (binding) => observations.push(binding),
  });
  const result = await handle.result;
  backend.release('run-o3');
  return { root, agentDir, result, observations };
}

test('[O3-Q17/Q18] foreground 纯文本消息以 start/end anchor 读取为 exact', async () => {
  const { root, agentDir, result, observations } = await foreground(fauxAssistantMessage('FOREGROUND_TEXT_ONLY'));
  try {
    assert.equal(result.error, undefined);
    const binding = observations.at(-1);
    assert.ok(binding);
    assert.equal(typeof binding.endAnchor, 'string');
    assert.ok(binding.startAnchor === null || typeof binding.startAnchor === 'string');
    const page = await readAttemptTranscript(readOptions(binding, agentDir));
    assert.equal(page.coverage, 'exact');
    assert.equal(page.completeness, 'exact');
    assert.ok(page.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'FOREGROUND_TEXT_ONLY'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O3-Q18] foreground provider 失败仍记录终态 anchor，已提交文本可读', async () => {
  const { root, agentDir, result, observations } = await foreground(fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'FAUX_FAIL' }));
  try {
    assert.match(result.error ?? '', /FAUX_FAIL/);
    const binding = observations.at(-1);
    assert.ok(binding);
    assert.equal(typeof binding.endAnchor, 'string');
    const page = await readAttemptTranscript(readOptions(binding, agentDir));
    assert.equal(page.coverage, 'exact');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O3-Q17/Q18] detached 纯文本消息落盘 observation.json 后可精确读取', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'o3-detached-'));
  const previous = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-o3-detached', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const ref = { runId: 'run-o3-text', attemptId: 'attempt-o3-text' };
    const handle = await startDetachedRun({
      ...ref, agent, task: 'detached text only', mode: 'background', cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined);
    const base = path.join(agentDir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId);
    const manifest = JSON.parse(await readFile(path.join(base, 'manifest.json'), 'utf8')) as { nonce: string };
    const binding = readObservationFile(agentDir, ref, manifest.nonce);
    assert.ok(binding, 'atomic observation snapshot must be valid');
    assert.equal(typeof binding.endAnchor, 'string');
    const page = await readAttemptTranscript(readOptions(binding, agentDir));
    assert.equal(page.coverage, 'exact');
    assert.ok(page.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'DETACHED_REAL_DONE'));
  } finally {
    if (previous === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('[O3-Q18] 旧 runner 没有 observation 文件时不伪造 exact', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'o3-legacy-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(agentDir, { recursive: true });
    assert.equal(readObservationFile(agentDir, { runId: 'old', attemptId: 'old-a' }), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[F04-Q17] real SDK committed text is readable through the live binding before result settles', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'o3-live-'));
  const cwd = path.join(root, 'work');
  const agentDir = path.join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'faux-o3-live', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage('LIVE_COMMITTED_TEXT')]);
  const model = runtime.getModel('faux-o3-live', 'faux-1');
  assert.ok(model);
  const ctx = { model, modelRegistry: new ModelRegistry(runtime), thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
  const backend = createSdkRunBackend({ modelRuntime: runtime });
  backend.register('run-live', ctx, agentDir);
  let binding: ObservationBinding | undefined;
  let live: Promise<void> | undefined;
  try {
    const handle = await backend.backend.start({
      runId: 'run-live', attemptId: 'attempt-live', agent, task: 'live text', mode: 'foreground', cwd,
      onObservation: (next) => { binding = next; },
      onUsage: () => {
        if (live !== undefined || binding === undefined) return;
        live = new Promise((resolve) => setTimeout(resolve, 50)).then(() => readAttemptTranscript(readOptions(binding!, agentDir))).then((page) => {
          assert.ok(page.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'LIVE_COMMITTED_TEXT'), JSON.stringify(page.entries));
        });
      },
    });
    const result = await handle.result;
    assert.equal(result.error, undefined);
    await live;
  } finally {
    backend.release('run-live');
    await rm(root, { recursive: true, force: true });
  }
});
