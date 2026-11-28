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
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'p0b-compaction-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false, contextWindow: 200000, maxTokens: 4096 }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({ compaction: { enabled: false } });
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0B_COMPACTION_PROBE',
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: [], resourceLoader: loader,
  sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
});
const { session } = created;
await session.bindExtensions({ mode: 'print', onError: (e) => console.error('EXT_ERROR', e) });

const events = [];
session.subscribe((event) => {
  if (event.type.startsWith('compaction')) events.push({ type: event.type, reason: event.reason ?? null });
});

const filler = 'P0B_COMPACTION_FILLER '.repeat(400);
for (let turn = 0; turn < 8; turn++) {
  faux.setResponses([fauxAssistantMessage(`P0B_TURN_${turn} ${filler}`)]);
  await session.prompt(`User turn ${turn}: ${filler}`, { expandPromptTemplates: false });
  await session.waitForIdle();
}
const before = session.state.messages.map((message) => message.role);

faux.setResponses([fauxAssistantMessage('P0B_COMPACTION_SUMMARY')]);
let result;
let error = null;
try {
  result = await session.compact('Summarize the probe transcript.');
} catch (caught) {
  error = String(caught);
}
await session.waitForIdle();
const after = session.state.messages.map((message) => message.role);
console.log(JSON.stringify({
  before,
  after,
  compactionResult: result ?? null,
  error,
  events,
  assistantTexts: session.state.messages.filter((message) => message.role === 'assistant')
    .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')),
  sessionFile: session.sessionFile,
}, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
