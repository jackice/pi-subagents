import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { Type } from 'typebox';

const root = await mkdtemp(path.join(tmpdir(), 'p0b-abort-'));
const report = { checks: {}, errors: [] };

async function makeSession(caseName, { tools, customTools, fauxOptions }) {
  const cwd = path.join(root, caseName, 'work');
  const agentDir = path.join(root, caseName, 'agent');
  const sessionsDir = path.join(root, caseName, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }], ...fauxOptions });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('faux', 'faux-1');
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: `P0B_${caseName.toUpperCase()}`,
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools, customTools, resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
  });
  await created.session.bindExtensions({ mode: 'print', onError: (e) => report.errors.push(String(e)) });
  return { ...created, faux, cwd };
}

// ---------- 1. abort during a tool that ignores the signal ----------
{
  let toolStarted = false;
  let toolCompleted = false;
  let signalAborted = false;
  const canary = path.join(root, 'abort-tool-canary');
  const slowTool = defineTool({
    name: 'slow_probe',
    label: 'Slow probe',
    description: 'Slow tool that ignores abort to expose cleanup boundaries.',
    parameters: Type.Object({}),
    execute: async (_id, _params, signal) => {
      toolStarted = true;
      signal?.addEventListener('abort', () => { signalAborted = true; }, { once: true });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      toolCompleted = true;
      await import('node:fs').then(({ writeFileSync }) => writeFileSync(canary, 'TOOL_COMPLETED_AFTER_ABORT'));
      return { content: [{ type: 'text', text: 'SLOW_TOOL_DONE' }], details: null };
    },
  });
  const { session, faux } = await makeSession('abort-tool', {
    tools: ['slow_probe'], customTools: [slowTool], fauxOptions: {},
  });
  const events = [];
  let abortStartedAt = 0;
  let abortFinishedAt = 0;
  let settled = null;
  session.subscribe((event) => {
    events.push(event.type);
    if (event.type === 'agent_settled') settled = { aborted: event.aborted };
    if (event.type === 'tool_execution_start') {
      setTimeout(() => {
        abortStartedAt = performance.now();
        void session.abort().then(() => { abortFinishedAt = performance.now(); });
      }, 300);
    }
  });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0B_AFTER_ABORT_TOOL'),
  ]);
  let promptError = null;
  try {
    await session.prompt('Run the slow tool.', { expandPromptTemplates: false });
  } catch (error) {
    promptError = String(error);
  }
  await session.waitForIdle();
  report.checks.abortDuringTool = {
    toolStarted,
    signalAborted,
    toolCompleted,
    canaryExists: existsSync(canary),
    abortMs: abortFinishedAt ? Math.round(abortFinishedAt - abortStartedAt) : null,
    settled,
    promptError,
    events,
  };
  session.dispose();
}

// ---------- 2. abort during the model stream ----------
{
  const { session, faux } = await makeSession('abort-stream', { tools: [], customTools: [], fauxOptions: { tokensPerSecond: 1 } });
  const events = [];
  let settled = null;
  session.subscribe((event) => {
    events.push(event.type);
    if (event.type === 'agent_settled') settled = { aborted: event.aborted };
  });
  faux.setResponses([fauxAssistantMessage('P0B_ABORT_STREAM_SHOULD_NOT_COMPLETE')]);
  const startedAt = performance.now();
  const promptPromise = session.prompt('Start a slow stream.', { expandPromptTemplates: false });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await session.abort();
  await promptPromise.catch(() => {});
  await session.waitForIdle();
  report.checks.abortDuringStream = {
    elapsedMs: Math.round(performance.now() - startedAt),
    settled,
    abortEvents: events.filter((type) => type.includes('abort')),
    assistantTexts: session.state.messages.filter((message) => message.role === 'assistant')
      .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')),
  };
  session.dispose();
}

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
