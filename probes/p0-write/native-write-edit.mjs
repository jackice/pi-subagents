import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'p0-native-write-'));
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
const sessionsDir = path.join(root, 'sessions');
await mkdir(cwd, { recursive: true }); await mkdir(agentDir, { recursive: true }); await mkdir(sessionsDir, { recursive: true });
const file = path.join(cwd, 'fixture.txt');
const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('faux', 'faux-1');
const settings = SettingsManager.inMemory({});
const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'P0_NATIVE_WRITE' });
await loader.reload();
const created = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off', tools: ['write', 'edit'], resourceLoader: loader, sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings });
const session = created.session;
await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
faux.setResponses([
  fauxAssistantMessage([fauxToolCall('write', { path: file, content: 'P0_WRITE_CONTENT\n' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage([fauxToolCall('edit', { path: file, oldText: 'P0_WRITE_CONTENT', newText: 'P0_EDIT_CONTENT' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('P0_NATIVE_DONE'),
]);
await session.prompt('write then edit', { expandPromptTemplates: false });
await session.waitForIdle();
const bytes = await readFile(file, 'utf8');
const results = session.state.messages.filter((message) => message.role === 'toolResult').map((message) => ({ toolName: message.toolName, isError: message.isError, text: message.content.map((block) => block.text ?? '').join('') }));
const report = { file, bytes, tools: session.getActiveToolNames(), results, final: session.state.messages.filter((m) => m.role === 'assistant').map((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text).join('')).at(-1) };
console.log(JSON.stringify(report, null, 2));
session.dispose();
await rm(root, { recursive: true, force: true });
assert.equal(bytes, 'P0_EDIT_CONTENT\n');
assert.deepEqual(results.map((r) => r.isError), [false, false]);
assert.equal(report.final, 'P0_NATIVE_DONE');
