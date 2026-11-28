import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'p0b-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });
const fixture = path.join(cwd, 'fixture.txt');
await writeFile(fixture, 'P0B_FIXTURE_CONTENT\n', 'utf8');

const report = {
  piVersion: process.env.P0B_PI_VERSION,
  isolatedRoots: { cwd, agentDir, sessionsDir },
  checks: {},
  events: {},
  errors: [],
};

const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
const runtime = await ModelRuntime.create({
  allowModelNetwork: false,
  refreshOnCreate: false,
  modelsPath: null,
  authPath: path.join(agentDir, 'auth.json'),
});
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
assert.ok(model, 'faux model must be resolvable');
report.model = { provider: model.provider, id: model.id, api: model.api };

const settings = SettingsManager.inMemory({});
const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: settings,
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  systemPrompt: 'DETERMINISTIC_PROBE_SYSTEM_PROMPT',
});
await loader.reload();
report.checks.loader = {
  extensions: loader.getExtensions().extensions?.length ?? null,
  skills: loader.getSkills().skills.length,
  prompts: loader.getPrompts().prompts.length,
  themes: loader.getThemes().themes.length,
  agentsFiles: loader.getAgentsFiles().agentsFiles.length,
  systemPrompt: loader.getSystemPrompt(),
};

const sessionManager = SessionManager.create(cwd, sessionsDir);
const created = await createAgentSession({
  cwd,
  agentDir,
  modelRuntime: runtime,
  model,
  thinkingLevel: 'off',
  tools: ['read', 'grep', 'find', 'ls'],
  resourceLoader: loader,
  sessionManager,
  settingsManager: settings,
});
const { session, extensionsResult } = created;
report.checks.createAgentSession = {
  hasSession: Boolean(session),
  extensionCount: extensionsResult.extensions?.length ?? null,
  extensionErrors: extensionsResult.errors ?? null,
  modelFallbackMessage: created.modelFallbackMessage ?? null,
};

await session.bindExtensions({
  mode: 'print',
  onError: (error) => report.errors.push(String(error)),
});

report.checks.toolsBeforePrompt = {
  active: session.getActiveToolNames(),
  callable: session.getCallableToolNames(),
  all: session.getAllTools().map((tool) => ({ name: tool.name, source: tool.sourceInfo?.source ?? null })),
};

const eventCounts = {};
const toolEvents = [];
session.subscribe((event) => {
  eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
  if (event.type.startsWith('tool_execution_')) {
    toolEvents.push({
      type: event.type,
      toolName: event.toolCall?.name ?? null,
      isError: event.isError ?? null,
    });
  }
});

faux.setResponses([
  fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0B_DONE'),
]);
await session.prompt('Read fixture.txt and then answer P0B_DONE.', { expandPromptTemplates: false });
await session.waitForIdle();

const messages = session.state.messages;
const assistantTexts = messages
  .filter((message) => message.role === 'assistant')
  .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''));
const toolResults = messages.filter((message) => message.role === 'toolResult');
report.messages = {
  roles: messages.map((message) => message.role),
  assistantTexts,
  toolResultCount: toolResults.length,
  toolResultText: toolResults.map((message) => message.content.map((block) => block.text ?? '').join('')).join('\n'),
  usage: messages.filter((message) => message.role === 'assistant').map((message) => message.usage),
};
report.events = { counts: eventCounts, toolEvents };

assert.equal(toolResults.length, 1, 'read tool must execute once');
assert.match(report.messages.toolResultText, /P0B_FIXTURE_CONTENT/, 'read result must contain fixture content');
assert.equal(assistantTexts.at(-1), 'P0B_DONE', 'final assistant text must be authoritative');
assert.ok(!session.getCallableToolNames().some((name) => name === 'bash' || name === 'write' || name === 'edit'), 'unrequested mutating tools must not be callable');

report.status = 'PASS';
session.dispose();
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
