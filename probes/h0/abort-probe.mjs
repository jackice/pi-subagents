#!/usr/bin/env node
// H0-07：前台 Esc/abort 与工具 execute 的 signal 联动探针。
// 验证 abort 能打断正在等待的 task 工具，并让调用方观察到 signal.aborted。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'h0-abort-'));
const report = { checks: [] };
const check = (id, fn) => {
  try {
    report.checks.push({ id, ok: true, detail: fn() });
  } catch (error) {
    report.checks.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};

const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });

const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'h0-abort-faux', api: 'faux', models: [{ id: 'h0-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('h0-abort-faux', 'h0-1');
assert.ok(model);

const seen = { started: false, aborted: false, reason: undefined, promiseRejected: false };
const factory = (pi) => {
  pi.registerTool({
    name: 'task',
    label: 'Task',
    description: 'waits until aborted',
    parameters: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: false },
    execute: async (_toolCallId, _params, signal) => {
      seen.started = true;
      await new Promise((resolve) => {
        const finish = (reason) => { seen.reason = reason; resolve(undefined); };
        if (signal === undefined) return finish('no-signal');
        if (signal.aborted) { seen.aborted = true; return finish('already-aborted'); }
        signal.addEventListener('abort', () => { seen.aborted = true; finish('abort-event'); }, { once: true });
        setTimeout(() => finish('timeout'), 5000);
      });
      return { content: [{ type: 'text', text: 'wait_cancelled' }], details: { aborted: seen.aborted } };
    },
  });
};

const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: SettingsManager.inMemory(),
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  extensionFactories: [{ name: 'h0-abort', factory }],
});
await loader.reload();
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('task', { action: 'wait' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('H0_ABORT_DONE'),
]);
const created = await createAgentSession({
  cwd, agentDir, model, thinkingLevel: 'off', tools: ['task'],
  resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, path.join(agentDir, 'sessions')),
  settingsManager: SettingsManager.inMemory(),
  modelRuntime: runtime,
});
await created.session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });

const run = created.session.prompt('Wait until aborted.', { expandPromptTemplates: false });
const deadline = Date.now() + 5000;
while (!seen.started && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
check('execute-started', () => {
  assert.equal(seen.started, true, 'tool must start before abort');
  return seen;
});
created.session.abort();
await Promise.race([run.catch((error) => { seen.promiseRejected = true; seen.reason = String(error); }), new Promise((resolve) => setTimeout(resolve, 4000))]);

check('abort-reaches-tool-signal', () => {
  assert.equal(seen.aborted, true, `expected signal abort, saw ${JSON.stringify(seen)}`);
  return seen;
});

created.session.dispose();
await rm(root, { recursive: true, force: true });
report.pass = report.checks.every((entry) => entry.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
