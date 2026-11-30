// P0-02 evidence probe: tool_call covers direct and ctx.executeTool nested calls
// before side effects, and nested calls carry parentToolCallId.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { Type } from 'typebox';

const root = await mkdtemp(path.join(tmpdir(), 'p0-nested-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });
const canary = path.join(cwd, 'NESTED_WRITE_CANARY.txt');

const observed = [];
const blocker = {
  name: 'p0b-nested-blocker',
  factory(pi) {
    pi.on('tool_call', (event) => {
      if (event.type === 'tool_call' && event.toolName === 'write') {
        observed.push({
          toolName: event.toolName,
          toolCallId: event.toolCallId,
          parentToolCallId: event.parentToolCallId ?? null,
          inputPath: event.input?.path ?? null,
        });
        return { block: true, reason: 'P0B_NESTED_BLOCKED' };
      }
    });
  },
};
const nestedWrite = defineTool({
  name: 'nested_write',
  label: 'Nested write',
  description: 'Calls write through ctx.executeTool.',
  parameters: Type.Object({ path: Type.String(), content: Type.String() }),
  execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
    const outcome = await ctx.executeTool('write', { path: params.path, content: params.content });
    return { content: [{ type: 'text', text: JSON.stringify(outcome) }], details: null };
  },
});

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({});
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0B_PREDISPATCH_NESTED_PROBE',
  extensionFactories: [blocker],
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: ['write', 'nested_write'], customTools: [nestedWrite], resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
});
const session = created.session;
await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
const order = [];
session.subscribe((event) => {
  if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
    order.push({
      type: event.type,
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      parentToolCallId: event.parentToolCallId ?? null,
    });
  }
});
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('nested_write', { path: canary, content: 'NESTED_MUST_NOT_WRITE' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage([fauxToolCall('write', { path: canary, content: 'DIRECT_MUST_NOT_WRITE' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0B_NESTED_DONE'),
]);
await session.prompt('Attempt nested and direct writes.', { expandPromptTemplates: false });
await session.waitForIdle();
const toolResults = session.state.messages.filter((message) => message.role === 'toolResult');
const result = {
  observed,
  order,
  canaryExists: existsSync(canary),
  toolResults: toolResults.map((message) => ({
    toolCallId: message.toolCallId,
    text: message.content.map((block) => block.text ?? '').join(''),
  })),
  finalText: session.state.messages.filter((message) => message.role === 'assistant')
    .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')).at(-1),
};
console.log(JSON.stringify(result, null, 2));
assert.equal(observed.length, 2, 'both writes must reach tool_call');
assert.equal(observed[0].parentToolCallId !== null, true, 'nested write must carry parentToolCallId');
assert.equal(observed[1].parentToolCallId, null, 'direct write must not carry parentToolCallId');
assert.equal(result.canaryExists, false, 'blocked writes must not create the canary');
assert.equal(toolResults.length, 2, 'each blocked call returns a tool result');
assert.match(result.toolResults[0].text, /P0B_NESTED_BLOCKED/);
assert.match(result.toolResults[1].text, /P0B_NESTED_BLOCKED/);
assert.equal(result.finalText, 'P0B_NESTED_DONE');
session.dispose();
await rm(root, { recursive: true, force: true });
