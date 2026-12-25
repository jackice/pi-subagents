import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const result = { probe: 'H2-packed-main-child', generatedAt: new Date().toISOString(), checks: {} };
const root = mkdtempSync(path.join(tmpdir(), 'v311-h2-main-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
const bundlePath = path.resolve('bundle/index.js');
const write = (file, content) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, content); };
try {
  write(path.join(cwd, 'fixture.txt'), 'H2_MAIN_CHILD_FIXTURE\n');
  write(path.join(agentDir, 'skills', 'alpha', 'SKILL.md'), '# alpha\n\n[Ref](docs/ref.md)\n');
  write(path.join(agentDir, 'skills', 'alpha', 'docs', 'ref.md'), 'H2_MAIN_CHILD_ALPHA\n');
  write(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read, edit, write\nskills: alpha\noptionalSkills: missing-opt\n---\nWorker body.\n');
  symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
  const providerModule = path.join(root, 'h2-faux-provider.mjs');
  write(providerModule, `import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
export async function register(runtime, manifest) {
  const state = globalThis.__H2_PACKED_MAIN_CHILD;
  const faux = fauxProvider({ provider: manifest.model.provider, api: 'faux', models: [{ id: manifest.model.id, reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  faux.setResponses([
    (context) => { state.childContexts.push(context); return fauxAssistantMessage([fauxToolCall('read', { path: state.fixture })], { stopReason: 'toolUse' }); },
    (context) => { state.childContexts.push(context); return fauxAssistantMessage('H2_PACKED_CHILD_DONE'); },
  ]);
}
`);
  globalThis.__H2_PACKED_MAIN_CHILD = { childContexts: [], fixture: path.join(cwd, 'fixture.txt') };
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_SUBAGENTS_TEST_HOOKS = '1';
  process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = providerModule;

  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'h2-main-faux', api: 'faux', models: [{ id: 'h2-main-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('h2-main-faux', 'h2-main-1');
  if (!model) throw new Error('main model unavailable');
  const mainContexts = [];
  let mainTurn = 0;
  faux.setResponses([
    (context) => {
      mainContexts.push(context);
      mainTurn += 1;
      return fauxAssistantMessage([fauxToolCall('task', { action: 'run', goal: 'H2 packed main task', mode: 'foreground', tasks: [{ agent: 'worker', task: 'Read fixture.txt and finish.' }] })], { stopReason: 'toolUse' });
    },
    (context) => {
      mainContexts.push(context);
      mainTurn += 1;
      return fauxAssistantMessage('H2_PACKED_MAIN_DONE');
    },
  ]);
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths: [bundlePath],
    systemPrompt: 'H2_PACKED_MAIN_PROMPT',
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off', tools: ['read', 'task'],
    resourceLoader: loader, sessionManager: SessionManager.create(cwd, path.join(root, 'sessions')), settingsManager: settings,
  });
  const { session } = created;
  const active = session.getActiveToolNames();
  await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
  await session.prompt('Delegate to worker and finish.', { expandPromptTemplates: false });
  await session.waitForIdle();
  session.dispose();

  const state = globalThis.__H2_PACKED_MAIN_CHILD;
  const mainText = JSON.stringify(mainContexts);
  const childText = JSON.stringify(state.childContexts);
  result.checks = {
    packageBundleUsed: bundlePath,
    activeMainTools: active,
    mainTurns: mainTurn,
    mainContexts: mainContexts.length,
    childContexts: state.childContexts.length,
    mainPayloadHasPrompt: mainText.includes('H2_PACKED_MAIN_PROMPT'),
    mainPayloadHasTaskTool: mainText.includes('"name":"task"'),
    childPayloadHasWorkerAndRequiredSkill: childText.includes('Worker body') && childText.includes('H2_MAIN_CHILD_ALPHA'),
    childPayloadOmitsWriterTools: !/"name":"(?:edit|write)"/u.test(childText),
    childReadFixture: childText.includes('H2_MAIN_CHILD_FIXTURE'),
    childFinal: JSON.stringify(state.childContexts).includes('Read fixture.txt') || state.childContexts.length >= 2,
  };
  const c = result.checks;
  result.verdict = c.activeMainTools.includes('task')
    && c.mainContexts >= 2
    && c.childContexts >= 2
    && c.mainPayloadHasPrompt
    && c.mainPayloadHasTaskTool
    && c.childPayloadHasWorkerAndRequiredSkill
    && c.childPayloadOmitsWriterTools
    && c.childReadFixture ? 'PASS' : 'FAIL';
} finally {
  delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  delete globalThis.__H2_PACKED_MAIN_CHILD;
  rmSync(root, { recursive: true, force: true });
}
const out = process.argv[2];
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
