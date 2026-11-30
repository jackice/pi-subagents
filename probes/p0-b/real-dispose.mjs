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

const realAgent = path.join(homedir(), '.pi', 'agent');
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-dispose-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const runtime = await ModelRuntime.create({ authPath: path.join(realAgent, 'auth.json'), allowModelNetwork: true });
const model = runtime.getModel('openai-codex', 'gpt-6-luna');
if (model === undefined) throw new Error('luna model unavailable');
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: SettingsManager.inMemory({}),
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_REAL_DISPOSE',
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'medium',
  tools: [], resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: SettingsManager.inMemory({}),
});
const session = created.session;
let events = 0;
session.subscribe(() => { events += 1; });
await session.bindExtensions({ mode: 'print', onError: () => undefined });
function snapshot() {
  const resources = {};
  for (const name of process.getActiveResourcesInfo()) resources[name] = (resources[name] ?? 0) + 1;
  return resources;
}
const before = snapshot();
const prompt = session.prompt('Write a 2000 word story about a robot. Do not use tools.', { expandPromptTemplates: false }).catch((error) => String(error));
await new Promise((resolve) => setTimeout(resolve, 800));
const disposedAt = Date.now();
session.dispose();
const promptOutcome = await Promise.race([prompt, new Promise((resolve) => setTimeout(() => resolve('prompt-timeout'), 8000))]);
await new Promise((resolve) => setTimeout(resolve, 2000));
const after = snapshot();
console.log(JSON.stringify({ model: `${model.provider}/${model.id}`, events, disposedAt, promptOutcome, before, after, listenerKeys: Object.keys(session._eventListeners ?? {}) }, null, 2));
await rm(root, { recursive: true, force: true });
