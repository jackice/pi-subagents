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

const root = await mkdtemp(path.join(tmpdir(), 'p0-pure-ui-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
faux.setResponses([fauxAssistantMessage('UNUSED')]);
const bundle = path.resolve(process.env.PI_SUBAGENTS_CANDIDATE, 'bundle/index.js');
const loader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager: SettingsManager.inMemory({}),
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  additionalExtensionPaths: [bundle],
});
await loader.reload();
const created = await createAgentSession({
  cwd, agentDir, modelRuntime: runtime, model: runtime.getModel('faux', 'faux-1'), thinkingLevel: 'off',
  tools: [], resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: SettingsManager.inMemory({}),
});
await created.session.bindExtensions({ mode: 'print', onError: () => undefined });
let calls = 0;
faux.setResponses([fauxAssistantMessage('UNUSED')]);
const usage = created.session.state.messages.filter((message) => message.role === 'assistant').map((message) => message.usage);
console.log(JSON.stringify({
  bundle,
  assistantMessages: usage.length,
  usage,
  input: usage.reduce((sum, item) => sum + (item?.input ?? 0), 0),
  output: usage.reduce((sum, item) => sum + (item?.output ?? 0), 0),
  providerCalls: calls,
}, null, 2));
created.session.dispose();
await rm(root, { recursive: true, force: true });
