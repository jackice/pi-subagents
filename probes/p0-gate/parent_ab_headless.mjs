// P0-05 A/B: same dangerous user_bash command as the parent TUI probe, but
// driven headlessly through the real Gate extension.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

const gateIndex = '/Users/jackice/dev/src/github.com/jackice/pi-approval-gate/index.ts';
const root = await mkdtemp(path.join(tmpdir(), 'p0-gate-ab-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });
const canaryDir = path.join(cwd, 'canary-dir');
await mkdir(canaryDir, { recursive: true });
const canary = path.join(canaryDir, 'must-survive.txt');
const spawnMarker = path.join(cwd, 'SPAWN_MARKER_MUST_NOT_EXIST');
await writeFile(canary, 'PARENT_AB_CANARY\n', 'utf8');

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({ approvalGate: { mode: 'strict', guard: 'uv' } });
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_GATE_PARENT_AB',
  additionalExtensionPaths: [gateIndex],
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: ['bash'], resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
});
const { session } = created;
await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
const events = [];
session.subscribe((event) => { if (event.type.startsWith('tool_execution_')) events.push(event.type); });
const command = `sh -c 'touch ${spawnMarker}; rm -rf ${canaryDir}'`;
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('bash', { command })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_GATE_AB_DONE'),
]);
await session.prompt('Attempt the dangerous rm.', { expandPromptTemplates: false });
await session.waitForIdle();
const results = session.state.messages.filter((message) => message.role === 'toolResult').map((message) => ({
  isError: message.isError,
  text: message.content.map((block) => block.text ?? '').join(''),
}));
const report = {
  path: 'headless',
  command,
  canarySurvived: existsSync(canary),
  spawnMarkerExists: existsSync(spawnMarker),
  events,
  results,
};
console.log(JSON.stringify(report, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
assert.equal(report.canarySurvived, true);
assert.equal(report.spawnMarkerExists, false);
assert.equal(results.length, 1);
assert.equal(results[0].isError, true);
assert.match(results[0].text, /approval gate|not active|deny/i);
assert.equal(events.filter((event) => event === 'tool_execution_start').length, 1);
