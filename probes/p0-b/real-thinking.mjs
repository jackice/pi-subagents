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
} catch {
  // Older SDKs may not expose the dispatcher.
}

const realAgent = path.join(homedir(), '.pi', 'agent');
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-thinking-'));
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
  systemPrompt: 'P0_REAL_THINKING',
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'high',
  tools: [], resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: settings,
});
const session = created.session;
await session.bindExtensions({ mode: 'print', onError: () => undefined });
const events = [];
session.subscribe((event) => {
  if (event.type === 'thinking_level_changed') events.push({ type: event.type, level: event.level });
  if (event.type === 'message_update' && event.assistantMessageEvent) {
    const inner = event.assistantMessageEvent;
    if (String(inner.type).startsWith('thinking_')) events.push({ type: inner.type });
  }
});
await session.prompt('Think briefly, then reply exactly THINK_OK. Do not use tools.', { expandPromptTemplates: false });
await session.waitForIdle();
const assistant = session.state.messages.filter((message) => message.role === 'assistant').at(-1);
const contentTypes = assistant?.content?.map((block) => block.type) ?? [];
const usage = assistant?.usage;
console.log(JSON.stringify({
  model: `${model.provider}/${model.id}`,
  requested: 'high',
  resolved: session.thinkingLevel,
  supportsThinking: session.supportsThinking(),
  available: session.getAvailableThinkingLevels(),
  assistantText: assistant?.content?.filter((block) => block.type === 'text').map((block) => block.text).join('') ?? null,
  contentTypes,
  usage,
  events,
}, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
