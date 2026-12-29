import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, type FauxProviderHandle } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { reattachDetachedRun, startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { SubagentService } from '../../src/runtime/subagent-service.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import { projectAttempt } from '../../src/ui/projection.ts';
import type { AgentRun, BackendResult } from '../../src/runtime/subagent-service.ts';

const explicit = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\nmodel: faux-o1/faux-1\nthinking: high\n---\nWork.\n', '/agents/worker.md');
const inherit = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nWork.\n', '/agents/worker.md');

async function sandbox(): Promise<{ root: string; cwd: string; agentDir: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'o1-model-'));
  const cwd = path.join(root, 'work');
  const agentDir = path.join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  return { root, cwd, agentDir };
}

async function runtimeWith(agentDir: string, provider: string): Promise<{ runtime: ModelRuntime; faux: FauxProviderHandle }> {
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider, api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  return { runtime, faux };
}

test('[O1-Q04] explicit 模型/Thinking 以实际传入 SDK 的值为 resolved，并观察真实响应模型', async () => {
  const { root, cwd, agentDir } = await sandbox();
  try {
    const { runtime, faux } = await runtimeWith(agentDir, 'faux-o1');
    faux.setResponses([fauxAssistantMessage('EXPLICIT_DONE')]);
    const model = runtime.getModel('faux-o1', 'faux-1');
    assert.ok(model);
    const ctx = { model, modelRegistry: new ModelRegistry(runtime), thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const backend = createSdkRunBackend({ modelRuntime: runtime });
    backend.register('run-explicit', ctx, agentDir);
    const seen: unknown[] = [];
    const handle = await backend.backend.start({
      runId: 'run-explicit', attemptId: 'attempt-explicit', agent: explicit, task: 'explicit', mode: 'foreground', cwd,
      onModelInfo: (info) => seen.push(info),
    });
    const result = await handle.result;
    backend.release('run-explicit');
    assert.equal(result.error, undefined);
    assert.deepEqual(result.modelInfo, {
      resolved: { provider: 'faux-o1', modelId: 'faux-1', thinkingLevel: 'high' },
      observed: { provider: 'faux-o1', modelId: 'faux-1' },
    });
    assert.ok(seen.some((info) => typeof info === 'object' && info !== null && 'resolved' in info));
    assert.ok(seen.some((info) => typeof info === 'object' && info !== null && 'observed' in info));
    assert.equal(faux.state.callCount, 1, 'model metadata must not add provider requests');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q04] inherit 使用当前父模型，Thinking 取父级级别', async () => {
  const { root, cwd, agentDir } = await sandbox();
  try {
    const { runtime, faux } = await runtimeWith(agentDir, 'faux-o1-inherit');
    faux.setResponses([fauxAssistantMessage('INHERIT_DONE')]);
    const model = runtime.getModel('faux-o1-inherit', 'faux-1');
    assert.ok(model);
    const ctx = { model, thinkingLevel: 'low', cwd, isProjectTrusted: () => false } as never;
    const backend = createSdkRunBackend({ modelRuntime: runtime });
    backend.register('run-inherit', ctx, agentDir);
    const handle = await backend.backend.start({
      runId: 'run-inherit', attemptId: 'attempt-inherit', agent: inherit, task: 'inherit', mode: 'foreground', cwd,
    });
    const result = await handle.result;
    backend.release('run-inherit');
    assert.equal(result.error, undefined);
    assert.deepEqual(result.modelInfo?.resolved, { provider: 'faux-o1-inherit', modelId: 'faux-1', thinkingLevel: 'low' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q04] SDK setup 失败不发送 resolved，也不发起模型请求', async () => {
  const { root, cwd, agentDir } = await sandbox();
  try {
    const { runtime, faux } = await runtimeWith(agentDir, 'faux-o1-missing');
    const model = runtime.getModel('faux-o1-missing', 'faux-1');
    assert.ok(model);
    const ctx = { model, modelRegistry: new ModelRegistry(runtime), thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const backend = createSdkRunBackend({ modelRuntime: runtime });
    backend.register('run-missing', ctx, agentDir);
    const seen: unknown[] = [];
    const agent = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\nmodel: missing/model\n---\nWork.\n', '/agents/worker.md');
    await assert.rejects(() => backend.backend.start({
      runId: 'run-missing', attemptId: 'attempt-missing', agent, task: 'missing', mode: 'foreground', cwd,
      onModelInfo: (info) => seen.push(info),
    }), /model not found|outside the configured scope/);
    assert.deepEqual(seen, []);
    assert.equal(faux.state.callCount, 0);
    backend.release('run-missing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q05] detached runner 结果与事件携带真实 resolved/observed 模型', async () => {
  const { root, cwd, agentDir } = await sandbox();
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  const previousModel = process.env.PI_SUBAGENTS_TEST_MODEL;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    process.env.PI_SUBAGENTS_TEST_MODEL = 'faux-o1-detached/faux-1';
    const ctx = { model: { provider: 'parent-model', id: 'parent-1' }, thinkingLevel: 'medium', cwd, isProjectTrusted: () => false } as never;
    const runId = 'run-detached-model';
    const attemptId = 'attempt-detached-model';
    const handle = await startDetachedRun({
      runId, attemptId, agent: inherit, task: 'detached model', mode: 'background', cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.deepEqual(result.modelInfo?.resolved, { provider: 'faux-o1-detached', modelId: 'faux-1', thinkingLevel: 'medium' });
    assert.deepEqual(result.modelInfo?.observed, { provider: 'faux-o1-detached', modelId: 'faux-1' });
    const events = (await readFile(path.join(agentDir, 'subagents', 'runs', runId, 'attempts', attemptId, 'events.jsonl'), 'utf8'))
      .trim().split('\n').map((line) => JSON.parse(line) as { event?: { type?: string } });
    assert.ok(events.some((entry) => entry.event?.type === 'model'));
  } finally {
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    if (previousModel === undefined) delete process.env.PI_SUBAGENTS_TEST_MODEL;
    else process.env.PI_SUBAGENTS_TEST_MODEL = previousModel;
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q05] 旧 runner 结果没有 modelInfo 时保持 unknown，不按父配置回填', async () => {
  const { root, agentDir } = await sandbox();
  try {
    const dir = path.join(agentDir, 'subagents', 'runs', 'run-old', 'attempts', 'attempt-old');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-old' }));
    await writeFile(path.join(dir, 'result.json'), JSON.stringify({
      version: 1, runId: 'run-old', attemptId: 'attempt-old', nonce: 'nonce-old', output: 'OLD_RUNNER',
      usage: { completeness: 'partial', modelRequests: 1 },
    }));
    const attached = await reattachDetachedRun({
      runId: 'run-old', attemptId: 'attempt-old', agentId: 'worker', task: 't', mode: 'background', state: 'running',
      cwd: root, tools: [], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
    }, agentDir);
    assert.equal(attached.kind, 'terminal');
    if (attached.kind !== 'terminal') return;
    assert.equal(attached.result.output, 'OLD_RUNNER');
    assert.equal(attached.result.modelInfo, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q06] 重复 model/usage 事件不重复推进快照', () => {
  const updates: AgentRun[] = [];
  const service = new SubagentService({ backend: { start: async () => assert.fail('no start') }, onUpdate: (run) => updates.push(run) });
  const settled = Promise.withResolvers<BackendResult>();
  let listener: ((event: unknown) => void) | undefined;
  const run: AgentRun = {
    runId: 'run-idem', attemptId: 'attempt-idem', agentId: 'worker', task: 't', mode: 'background', state: 'running',
    cwd: '/tmp', tools: [], queuedAt: 1, startedAt: 2, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
    modelInfo: { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' } },
  };
  assert.equal(service.reattach(run, {
    steer: async () => {},
    abort: async () => {},
    result: settled.promise,
    subscribe: (next) => { listener = next; },
  }), true);
  const afterAttach = updates.length;
  listener?.({ type: 'model', modelInfo: { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' } } });
  listener?.({ type: 'usage', usage: { input: 1, output: 2, modelRequests: 1 } });
  const afterFirst = updates.length;
  assert.ok(afterFirst > afterAttach);
  listener?.({ type: 'usage', usage: { input: 1, output: 2, modelRequests: 1 } });
  listener?.({ type: 'model', modelInfo: { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' } } });
  assert.equal(updates.length, afterFirst);
  settled.resolve({ output: 'done' });
});

test('[O1-Q06] run.json 往返保留 modelInfo，畸形 optional 降级但不改变终态', async () => {
  const { root, agentDir } = await sandbox();
  try {
    const store = new RunStore(agentDir);
    const base: AgentRun = {
      runId: 'run-store', attemptId: 'attempt-store', agentId: 'worker', task: 't', mode: 'foreground', state: 'succeeded',
      cwd: root, tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3, output: 'done',
      usage: { completeness: 'partial' }, cleanup: 'confirmed', revision: 2,
      modelInfo: {
        configured: { model: 'openai/configured', thinking: 'medium' },
        resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' },
        observed: { provider: 'openai', modelId: 'actual' },
      },
    };
    store.save(base);
    const reopened = new RunStore(agentDir);
    assert.deepEqual(reopened.get('run-store', 'attempt-store')?.modelInfo, base.modelInfo);
    // 测试边界：故意写入畸形 optional 字段，验证 store 只降级而不拒绝执行记录。
    const malformed = { ...base, runId: 'run-bad', attemptId: 'attempt-bad', modelInfo: { resolved: { provider: '', modelId: 7 } } } as unknown as AgentRun;
    reopened.save(malformed);
    const bad = new RunStore(agentDir).get('run-bad', 'attempt-bad');
    assert.equal(bad?.state, 'succeeded');
    assert.equal(bad?.modelInfo, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q06/Q08] result envelope 的 modelInfo/observation 在恢复时并入且不改变执行结论', async () => {
  const { root, agentDir } = await sandbox();
  try {
    const store = new RunStore(agentDir);
    const run: AgentRun = {
      runId: 'run-adopt', attemptId: 'attempt-adopt', agentId: 'worker', task: 't', mode: 'background', state: 'running',
      cwd: root, tools: [], queuedAt: 1, startedAt: 2, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
    };
    store.save(run);
    const dir = path.join(agentDir, 'subagents', 'runs', 'run-adopt', 'attempts', 'attempt-adopt');
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ nonce: 'nonce-adopt' }));
    await writeFile(path.join(dir, 'result.json'), JSON.stringify({
      version: 1,
      runId: 'run-adopt',
      attemptId: 'attempt-adopt',
      nonce: 'nonce-adopt',
      output: 'ok',
      usage: { completeness: 'partial', input: 3, output: 4, modelRequests: 1 },
      modelInfo: { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' }, observed: { provider: 'openai', modelId: 'actual' } },
      observation: { sessionPath: '/tmp/child.jsonl', nativeSessionId: 'native', startAnchor: 's', endAnchor: 'e', coverage: 'exact' },
    }));
    const reopened = new RunStore(agentDir).get('run-adopt', 'attempt-adopt');
    assert.equal(reopened?.state, 'succeeded');
    assert.deepEqual(reopened?.modelInfo?.resolved, { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' });
    assert.deepEqual(reopened?.observation, { sessionPath: '/tmp/child.jsonl', nativeSessionId: 'native', startAnchor: 's', endAnchor: 'e', coverage: 'exact' });
    assert.equal(existsSync(path.join(dir, 'run.json')), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[O1-Q07] 新 attempt 不继承旧 modelInfo；projection 只展示本 attempt 的事实', () => {
  const service = new SubagentService({ maxConcurrent: 0, backend: { start: async () => assert.fail('only queue') } });
  const first = service.create({
    runId: 'run-resume', attemptId: 'attempt-one', agent: inherit, task: 'first', mode: 'foreground', cwd: '/tmp',
    resolvedModel: { provider: 'openai', id: 'old-model' }, resolvedThinking: 'high',
  });
  const second = service.create({
    runId: 'run-resume', attemptId: 'attempt-two', agent: inherit, task: 'second', mode: 'foreground', cwd: '/tmp',
  });
  assert.deepEqual(first.modelInfo?.planned, { provider: 'openai', modelId: 'old-model', thinkingLevel: 'high' });
  assert.equal(first.modelInfo?.resolved, undefined);
  assert.deepEqual(second.modelInfo, { configured: { model: 'inherit' } });
  assert.deepEqual(projectAttempt(first, Date.now()).modelInfo, first.modelInfo);
  assert.deepEqual(projectAttempt(second, Date.now()).modelInfo, { configured: { model: 'inherit' } });
  assert.equal(projectAttempt({ ...second, modelInfo: undefined }, Date.now()).modelInfo, undefined);
});
