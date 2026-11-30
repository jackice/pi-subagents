// P0-02 evidence probe: cache warming timer creation/cancel with a faux model.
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

const root = await mkdtemp(path.join(tmpdir(), 'p0-faux-cache-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });

const runtime = await ModelRuntime.create({
  allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({
  provider: 'faux', api: 'faux',
  models: [{
    id: 'faux-cache',
    name: 'Faux Cache',
    reasoning: false,
    contextWindow: 200000,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 1, cacheWrite: 1_000_000 },
  }],
});
for (const model of faux.models) model.promptCache = { short: 20, long: 3600 };
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-cache');
if (model === undefined) throw new Error('faux model unavailable');
faux.setResponses([fauxAssistantMessage('CACHE_OK')]);
const settings = SettingsManager.inMemory({ cacheWarming: 'idle' });
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_FAUX_CACHE',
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
await new Promise((resolve) => setTimeout(resolve, 150));
const scheduled = { status: session.cacheWarmingStatus, resources: resources() };
session.dispose();
const disposed = { status: session.cacheWarmingStatus, resources: resources() };
await new Promise((resolve) => setTimeout(resolve, 12000));
const afterWait = { status: session.cacheWarmingStatus, resources: resources(), calls: faux.state.callCount };
console.log(JSON.stringify({
  model: `${model.provider}/${model.id}`,
  promptCache: model.promptCache,
  calls: faux.state.callCount,
  scheduled, disposed, afterWait,
}, null, 2));
await rm(root, { recursive: true, force: true });
