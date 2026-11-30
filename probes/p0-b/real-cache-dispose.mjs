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
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-cache-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const runtime = await ModelRuntime.create({ authPath: path.join(realAgent, 'auth.json'), allowModelNetwork: true });
const model = runtime.getModel('openai-codex', 'gpt-6-luna');
if (model === undefined) throw new Error('luna model unavailable');
const settings = SettingsManager.inMemory({ cacheWarming: 'idle' });
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_REAL_CACHE',
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
  tools: [], resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: settings,
});
const session = created.session;
await session.bindExtensions({ mode: 'print', onError: () => undefined });
function resources() {
  const out = {};
  for (const name of process.getActiveResourcesInfo()) out[name] = (out[name] ?? 0) + 1;
  return out;
}
await session.prompt('Reply exactly CACHE_OK.', { expandPromptTemplates: false });
await session.waitForIdle();
await new Promise((resolve) => setTimeout(resolve, 500));
const before = { status: session.cacheWarmingStatus, resources: resources() };
session.dispose();
const afterDispose = { status: session.cacheWarmingStatus, resources: resources() };
await new Promise((resolve) => setTimeout(resolve, 1500));
const afterWait = { status: session.cacheWarmingStatus, resources: resources() };
console.log(JSON.stringify({ model: `${model.provider}/${model.id}`, mode: 'idle', before, afterDispose, afterWait }, null, 2));
await rm(root, { recursive: true, force: true });
