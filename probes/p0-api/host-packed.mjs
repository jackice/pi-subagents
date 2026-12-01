import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxProvider } from '@earendil-works/pi-ai';
const root = process.env.P0_ROOT;
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true }); await mkdir(agentDir, { recursive: true }); await mkdir(sessionsDir, { recursive: true });
const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'faux-parent', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux-parent', 'faux-1');
const settings = SettingsManager.inMemory({});
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: settings,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  systemPrompt: 'P0_API_PACKED_HOST',
  additionalExtensionPaths: [process.env.P0_PRODUCT, process.env.P0_SECOND],
});
await loader.reload();
const created = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off', tools: [], resourceLoader: loader, sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings });
const keepAlive = setInterval(() => undefined, 1000);
await created.session.bindExtensions({ mode: 'print', onError: (error) => console.error('EXT_ERROR', error) });
const deadline = Date.now() + 60000;
while (!existsSync(process.env.P0_RESULT) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
const result = existsSync(process.env.P0_RESULT) ? JSON.parse(await readFile(process.env.P0_RESULT, 'utf8')) : null;
console.log(JSON.stringify({ exists: result !== null, result }, null, 2));
clearInterval(keepAlive);
if (process.env.P0_NO_DISPOSE === '1') process.exit(0);
created.session.dispose();
