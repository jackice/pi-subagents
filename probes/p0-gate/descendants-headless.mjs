// P0-05 evidence: abort an in-flight Gate bash command whose child ignores TERM.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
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
const root = await mkdtemp(path.join(tmpdir(), 'p0-gate-desc-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });

function sleepPids() {
  try {
    const out = execFileSync('pgrep', ['-f', 'sleep 300'], { encoding: 'utf8' }).trim();
    return out.length === 0 ? [] : out.split('\n').map(Number).filter(Number.isInteger);
  } catch {
    return [];
  }
}
const before = sleepPids();

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }], tokensPerSecond: 20 });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({ approvalGate: { mode: 'strict', guard: 'uv' } });
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_GATE_DESCENDANTS_PROBE',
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
let abortTimer;
let during = [];
session.subscribe((event) => {
  events.push(event.type);
  if (event.type === 'tool_execution_start') {
    abortTimer = setTimeout(() => { during = sleepPids(); session.abort().catch(() => undefined); }, 250);
  }
});
const command = "sh -c 'trap \"\" TERM; sleep 300'";
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('bash', { command })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_GATE_DESCENDANTS_DONE'),
]);
const started = performance.now();
const prompt = session.prompt('Run the long sleep.', { expandPromptTemplates: false });
try { await prompt; } catch { /* aborted prompts may reject */ }
clearTimeout(abortTimer);
await session.waitForIdle();
await new Promise((resolve) => setTimeout(resolve, 500));
const after = sleepPids();
const result = {
  command,
  elapsedMs: Math.round(performance.now() - started),
  events,
  before,
  during,
  after,
  leaked: after.filter((pid) => !before.includes(pid)),
  toolResults: session.state.messages.filter((message) => message.role === 'toolResult').map((message) => ({
    isError: message.isError,
    text: message.content.map((block) => block.text ?? '').join(''),
  })),
};
console.log(JSON.stringify(result, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
assert.ok(result.events.includes('tool_execution_start'));
assert.ok(result.during.length > result.before.length, `expected a live sleep before abort, got during=${result.during.join(',')}`);
assert.equal(result.leaked.length, 0, `leaked descendants: ${result.leaked.join(',')}`);
