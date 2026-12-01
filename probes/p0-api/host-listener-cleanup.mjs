import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxProvider } from '@earendil-works/pi-ai';
const root = process.env.P0_ROOT;
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true }); await mkdir(agentDir, { recursive: true }); await mkdir(sessionsDir, { recursive: true });
function resources() {
  const out = {};
  for (const name of process.getActiveResourcesInfo()) out[name] = (out[name] ?? 0) + 1;
  return out;
}
const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'faux-parent', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux-parent', 'faux-1');
const settings = SettingsManager.inMemory({});
const samples = [];
for (let index = 0; index < 3; index++) {
  const resultPath = path.join(root, `cleanup-${index}.json`);
  process.env.P0_RESULT = resultPath;
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: `P0_API_CLEANUP_${index}`, additionalExtensionPaths: [process.env.P0_PRODUCT, process.env.P0_SECOND] });
  await loader.reload();
  const created = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off', tools: [], resourceLoader: loader, sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings });
  const keepAlive = setInterval(() => undefined, 1000);
  try {
    await created.session.bindExtensions({ mode: 'print', onError: (error) => console.error('EXT_ERROR', error) });
    samples.push({ index, afterBind: resources() });
  } finally {
    created.session.dispose();
    clearInterval(keepAlive);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  samples.push({ index, afterDispose: resources() });
}
console.log(JSON.stringify(samples, null, 2));
