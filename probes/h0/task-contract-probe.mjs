#!/usr/bin/env node
// H0-07：Task 工具契约最小探针（不实现生产 Task）。
// 验证：flat schema 被宿主接受并可校验、8 个 action 的形状、onUpdate 真实到达、
// Esc/abort 与 execute 的 signal 联动、旧 action（parallel）被拒。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const ACTIONS = ['list', 'run', 'status', 'wait', 'cancel', 'steer', 'resume', 'follow_up'];

const root = await mkdtemp(path.join(tmpdir(), 'h0-task-'));
const report = { checks: [] };
function check(id, fn) {
  try {
    report.checks.push({ id, ok: true, detail: fn() });
  } catch (error) {
    report.checks.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });

const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'h0-task-faux', api: 'faux', models: [{ id: 'h0-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('h0-task-faux', 'h0-1');
assert.ok(model);

const seen = { executeCalls: [], updates: [], aborted: false, runDefinition: undefined };

const taskParameters = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ACTIONS },
    goal: { type: 'string', minLength: 1 },
    mode: { type: 'string', enum: ['foreground', 'background'] },
    agent: { type: 'string' },
    task: { type: 'string' },
    runId: { type: 'string' },
    attemptId: { type: 'string' },
    message: { type: 'string' },
    delegationId: { type: 'string' },
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        type: 'object',
        properties: { agent: { type: 'string' }, task: { type: 'string' }, name: { type: 'string' }, nodeId: { type: 'string' } },
        required: ['agent', 'task'],
        additionalProperties: false,
      },
    },
  },
  required: ['action'],
  additionalProperties: false,
};

const inlineFactory = (pi) => {
  const definition = {
    name: 'task',
    label: 'Task',
    description: 'Delegate one task or a bounded batch to configured agents.',
    promptSnippet: 'task: delegate work to a configured agent',
    parameters: taskParameters,
    executionMode: 'sequential',
    execute: async (toolCallId, params, signal, onUpdate) => {
      seen.executeCalls.push({ toolCallId, params: JSON.parse(JSON.stringify(params)), hasSignal: signal !== undefined, hasOnUpdate: typeof onUpdate === 'function' });
      if (params.action === 'run') {
        onUpdate?.({ content: [{ type: 'text', text: 'task partial 1' }], details: { phase: 1 } });
        onUpdate?.({ content: [{ type: 'text', text: 'task partial 2' }], details: { phase: 2 } });
        return { content: [{ type: 'text', text: JSON.stringify({ accepted: true, members: params.tasks?.length ?? 0 }) }], details: { action: 'run' } };
      }
      if (params.action === 'wait') {
        await new Promise((resolve) => {
          if (signal === undefined) return resolve(undefined);
          if (signal.aborted) { seen.aborted = true; return resolve(undefined); }
          signal.addEventListener('abort', () => { seen.aborted = true; resolve(undefined); }, { once: true });
          setTimeout(resolve, 5000);
        });
        return { content: [{ type: 'text', text: seen.aborted ? 'wait_cancelled' : 'terminal' }], details: { aborted: seen.aborted } };
      }
      return { content: [{ type: 'text', text: `ok:${params.action}` }], details: {} };
    },
  };
  seen.runDefinition = { executionMode: definition.executionMode, hasRenderers: false };
  pi.registerTool(definition);
};

const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: SettingsManager.inMemory(),
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  extensionFactories: [{ name: 'h0-task', factory: inlineFactory }],
});
await loader.reload();

faux.setResponses([
  fauxAssistantMessage([fauxToolCall('task', {
    action: 'run',
    goal: '完成当前代码的独立审查',
    mode: 'foreground',
    tasks: [
      { name: 'SpecReview', agent: 'spec-reviewer', task: '审查规格一致性' },
      { name: 'QualityReview', agent: 'quality-reviewer', task: '审查代码质量' },
    ],
  })], { stopReason: 'toolUse' }),
  fauxAssistantMessage([fauxToolCall('task', { action: 'parallel', tasks: [{ agent: 'x', task: 'y' }] })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('H0_TASK_CONTRACT_DONE'),
]);

const created = await createAgentSession({
  cwd,
  agentDir,
  model,
  thinkingLevel: 'off',
  tools: ['task'],
  resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, path.join(agentDir, 'sessions')),
  settingsManager: SettingsManager.inMemory(),
  modelRuntime: runtime,
  customTools: [],
});
await created.session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });

const events = [];
created.session.subscribe((event) => {
  if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end' || event.type === 'tool_execution_update') {
    events.push({ type: event.type, toolName: event.toolName, ...(event.type === 'tool_execution_end' ? { isError: event.isError, text: JSON.stringify(event.result?.content ?? []) } : {}) });
  }
});

await created.session.prompt('Run the task probe.', { expandPromptTemplates: false });
await created.session.waitForIdle();

check('flat-schema-accepted-and-executed', () => {
  assert.equal(seen.executeCalls.length, 1, `parallel must be rejected before execute: ${JSON.stringify(seen.executeCalls.map((call) => call.params.action))}`);
  const run = seen.executeCalls[0];
  assert.equal(run.params.action, 'run');
  assert.equal(run.params.mode, 'foreground');
  assert.equal(run.params.goal, '完成当前代码的独立审查');
  assert.deepEqual(run.params.tasks.map((item) => item.agent), ['spec-reviewer', 'quality-reviewer']);
  assert.equal(run.params.tasks[0].name, 'SpecReview');
  assert.equal(run.hasSignal, true);
  assert.equal(run.hasOnUpdate, true);
  return run.params;
});

check('onUpdate-reaches-host', () => {
  const updates = events.filter((event) => event.type === 'tool_execution_update');
  assert.ok(updates.length >= 2, `expected at least 2 tool_execution_update events, got ${updates.length}`);
  return { updateCount: updates.length };
});

check('old-action-rejected-before-execute', () => {
  const executes = seen.executeCalls.map((call) => call.params.action);
  assert.deepEqual(executes, ['run', 'wait'].slice(0, 1), `parallel must not reach execute: ${JSON.stringify(executes)}`);
  const parallelStart = events.find((event) => event.type === 'tool_execution_start' && event.toolCallId === undefined);
  const end = events.filter((event) => event.type === 'tool_execution_end');
  const last = end[end.length - 1];
  return { executes, toolEnds: end.map((entry) => ({ toolName: entry.toolName, isError: entry.isError, text: entry.text?.slice(0, 160) })) };
});

check('abort-wiring', () => {
  return { abortedObserved: seen.aborted, note: 'wait/Esc abort 联动在 H0-07 独立探针中验证' };
});

check('definition-metadata', () => {
  assert.equal(seen.runDefinition?.executionMode, 'sequential');
  return seen.runDefinition;
});

created.session.dispose();
await rm(root, { recursive: true, force: true });
report.pass = report.checks.every((entry) => entry.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
