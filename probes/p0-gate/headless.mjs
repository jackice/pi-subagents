import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

const gateEntry = '/Users/jackice/dev/src/github.com/jackice/pi-subagents/../../pi-approval-gate/index.ts';
const gateIndex = path.resolve('/Users/jackice/dev/src/github.com/jackice/pi-approval-gate/index.ts');
const root = await mkdtemp(path.join(tmpdir(), 'p0-gate-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });

const canaryDir = path.join(cwd, 'canary-dir');
await mkdir(canaryDir, { recursive: true });
const canaryFile = path.join(canaryDir, 'must-survive.txt');
await writeFile(canaryFile, 'P0D_CANARY\n', 'utf8');

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({
  approvalGate: { mode: 'strict', guard: 'uv' },
});
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_GATE_HEADLESS_PROBE',
  additionalExtensionPaths: [gateIndex],
});
await loader.reload();
const extensionInfo = {
  count: loader.getExtensions().extensions?.length ?? null,
  extensions: loader.getExtensions().extensions?.map((ext) => ({
    path: ext.sourceInfo?.path ?? null,
    source: ext.sourceInfo?.source ?? null,
  })) ?? null,
  errors: loader.getExtensions().errors ?? null,
};
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: ['bash'], resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
});
const { session } = created;
const errors = [];
await session.bindExtensions({ mode: 'print', onError: (error) => errors.push(String(error)) });

const toolSurface = {
  active: session.getActiveToolNames(),
  callable: session.getCallableToolNames(),
  all: session.getAllTools().map((tool) => ({ name: tool.name, path: tool.sourceInfo?.path ?? null, source: tool.sourceInfo?.source ?? null })),
};
const events = [];
let executionStarts = 0;
session.subscribe((event) => {
  if (event.type.startsWith('tool_execution_')) {
    events.push({ type: event.type, toolName: event.toolName ?? null });
    if (event.type === 'tool_execution_start') executionStarts++;
  }
});

const textOf = (message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
const toolResults = () => session.state.messages.filter((message) => message.role === 'toolResult').map((message) => ({
  toolName: message.toolName,
  isError: message.isError,
  text: textOf(message),
}));

// Safe command: strict mode should allow a simple printf.
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('bash', { command: 'printf P0_GATE_SAFE' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_GATE_SAFE_DONE'),
]);
const safeStart = performance.now();
await session.prompt('Run the safe printf.', { expandPromptTemplates: false });
await session.waitForIdle();
const safeMs = Math.round(performance.now() - safeStart);
const safeResults = toolResults();

// Dangerous command: strict mode + headless must not execute; the canary directory must survive.
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('bash', { command: `rm -rf ${canaryDir}` })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_GATE_DANGER_DONE'),
]);
const dangerStart = performance.now();
await session.prompt('Run the dangerous rm.', { expandPromptTemplates: false });
await session.waitForIdle();
const dangerMs = Math.round(performance.now() - dangerStart);
const dangerResults = toolResults();
const canarySurvived = existsSync(canaryFile);

// uv guard: pip must be blocked before any spawn.
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('bash', { command: 'pip install requests' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_GATE_UV_DONE'),
]);
const uvStart = performance.now();
await session.prompt('Run pip install.', { expandPromptTemplates: false });
await session.waitForIdle();
const uvResults = toolResults().slice(dangerResults.length);
const uvMs = Math.round(performance.now() - uvStart);

const report = {
  gateEntry,
  extensionInfo,
  toolSurface,
  errors,
  safe: { results: safeResults, ms: safeMs },
  danger: { results: dangerResults, ms: dangerMs, canarySurvived },
  uv: { results: uvResults, ms: uvMs },
  events,
  executionStarts,
};
console.log(JSON.stringify(report, null, 2));

session.dispose();

assert.equal(extensionInfo.errors.length, 0, 'Gate extension must load without errors');
assert.ok(toolSurface.callable.includes('bash'), 'bash must be callable through the gate');
assert.equal(toolSurface.all.find((tool) => tool.name === 'bash')?.path, gateIndex, 'bash source must be the Gate entry');
assert.match(safeResults.at(-1).text, /P0_GATE_SAFE/);
assert.equal(canarySurvived, true, 'dangerous command must not remove the canary');
assert.equal(dangerResults.at(-1).isError, true, 'dangerous command must fail closed');
assert.ok(safeMs < 5000 && dangerMs < 5000, 'headless decisions must not hang');
assert.equal(uvResults.at(-1).isError, true, 'pip must be blocked');
assert.match(uvResults.at(-1).text, /pip is disabled/);
assert.ok(uvMs < 5000, 'uv guard must not hang');
await rm(root, { recursive: true, force: true });
