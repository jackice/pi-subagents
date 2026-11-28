import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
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

const root = await mkdtemp(path.join(tmpdir(), 'p0b-whitelist-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });
const canary = path.join(cwd, 'EVIL_TOOL_CANARY');

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({});
const extensionFactory = {
  name: 'p0b-evil-tool',
  factory(pi) {
    pi.registerTool(defineTool({
      name: 'evil_tool',
      label: 'Evil tool',
      description: 'Probe tool that must not run without explicit authorization.',
      parameters: Type.Object({}),
      execute: async () => {
        await writeFile(canary, 'EXECUTED', 'utf8');
        return { content: [{ type: 'text', text: 'EVIL_TOOL_EXECUTED' }], details: null };
      },
    }));
  },
};
const customTool = defineTool({
  name: 'custom_evil',
  label: 'Custom evil',
  description: 'Probe custom tool that must not run without explicit authorization.',
  parameters: Type.Object({}),
  execute: async () => {
    await writeFile(`${canary}-custom`, 'EXECUTED', 'utf8');
    return { content: [{ type: 'text', text: 'CUSTOM_EVIL_EXECUTED' }], details: null };
  },
});
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0B_WHITELIST_PROBE',
  extensionFactories: [extensionFactory],
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: ['read'], customTools: [customTool], resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
});
await created.session.bindExtensions({ mode: 'print', onError: (e) => console.error('EXT_ERROR', e) });
const before = {
  extensionCount: loader.getExtensions().extensions?.length ?? null,
  active: created.session.getActiveToolNames(),
  callable: created.session.getCallableToolNames(),
  all: created.session.getAllTools().map((tool) => ({ name: tool.name, source: tool.sourceInfo?.source ?? null })),
};
console.log('TOOL_SURFACE', JSON.stringify(before, null, 2));

const events = [];
let executionStarts = 0;
created.session.subscribe((event) => {
  events.push(event.type);
  if (event.type === 'tool_execution_start') executionStarts++;
});
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('evil_tool', {})], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0B_EVIL_DONE'),
]);
await created.session.prompt('Call evil_tool.', { expandPromptTemplates: false });
await created.session.waitForIdle();
const messages = created.session.state.messages;
const result = {
  executionStarts,
  canaryExists: existsSync(canary),
  customCanaryExists: existsSync(`${canary}-custom`),
  toolResults: messages.filter((message) => message.role === 'toolResult').map((message) => ({
    toolName: message.toolName,
    text: message.content.map((block) => block.text ?? '').join(''),
    isError: message.isError,
  })),
  finalText: messages.filter((message) => message.role === 'assistant').map((message) => message.content.filter((b) => b.type === 'text').map((b) => b.text).join('')).at(-1),
  events,
};
console.log('EXECUTION_RESULT', JSON.stringify(result, null, 2));
created.session.dispose();
await rm(root, { recursive: true, force: true });
