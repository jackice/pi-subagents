import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';

try {
  const sdkEntry = import.meta.resolve('@earendil-works/pi-coding-agent');
  const dispatcher = await import(new URL('./core/http-dispatcher.js', sdkEntry).href);
  dispatcher.configureHttpDispatcher();
} catch {}

const realAgent = path.join(homedir(), '.pi', 'agent');
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-abort-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const runtime = await ModelRuntime.create({ authPath: path.join(realAgent, 'auth.json'), allowModelNetwork: true });
const model = runtime.getModel('openai-codex', 'gpt-6-luna');
if (model === undefined) throw new Error('luna model unavailable');
const settings = SettingsManager.inMemory({});
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_REAL_ABORT',
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: [], resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: settings,
});
const session = created.session;
await session.bindExtensions({ mode: 'print', onError: () => undefined });
const events = [];
session.subscribe((event) => {
  if (event.type.startsWith('message_') || event.type === 'agent_end' || event.type === 'turn_end') events.push(event.type);
});
const started = Date.now();
let promptError = null;
const prompt = session.prompt('Write a 5000 word essay about distributed systems. Do not use tools.', { expandPromptTemplates: false });
await new Promise((resolve) => setTimeout(resolve, 800));
await session.abort();
try { await prompt; } catch (error) { promptError = String(error); }
await session.waitForIdle();
const assistant = session.state.messages.filter((message) => message.role === 'assistant').at(-1);
const result = {
  model: `${model.provider}/${model.id}`,
  abortAfterMs: 800,
  elapsedMs: Date.now() - started,
  promptError,
  stopReason: assistant?.stopReason ?? null,
  textLength: assistant?.content?.filter((block) => block.type === 'text').map((block) => block.text).join('').length ?? 0,
  usage: assistant?.usage ?? null,
  eventTypes: [...new Set(events)],
};
console.log(JSON.stringify(result, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
