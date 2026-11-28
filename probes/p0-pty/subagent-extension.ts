import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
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

const canary = process.env.P0_SUBAGENT_CANARY;
const childRoot = process.env.P0_SUBAGENT_ROOT;

const run = {
  runId: null,
  state: 'idle',
  tools: [],
  transcript: [],
  finalText: null,
  session: null,
};

function writeCanary(name, content = name) {
  writeFileSync(`${canary}.${name}`, content, 'utf8');
}

function renderHud(ctx) {
  const lines = [
    `P0_SUBAGENT_${run.state.toUpperCase()}`,
    `run=${run.runId ?? 'none'} tools=${run.tools.length}`,
  ];
  for (const tool of run.tools.slice(-2)) lines.push(`tool=${tool.name}:${tool.phase}`);
  ctx.ui.setWidget('p0-subagent', lines);
}

function appendTranscript(line) {
  run.transcript.push(line);
  if (run.transcript.length > 40) run.transcript.splice(0, run.transcript.length - 40);
}

async function executeChild(ctx) {
  if (run.state === 'running') return;
  run.runId = randomUUID();
  run.state = 'running';
  run.tools = [];
  run.transcript = [`[run] ${run.runId}`];
  run.finalText = null;
  renderHud(ctx);
  writeCanary('started', run.runId);

  const base = path.join(childRoot, run.runId);
  const cwd = path.join(base, 'work');
  const agentDir = path.join(base, 'agent');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const fixture = path.join(cwd, 'fixture.txt');
  writeFileSync(fixture, 'P0_SUBAGENT_FIXTURE_CONTENT\n', 'utf8');

  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    refreshOnCreate: false,
    modelsPath: null,
    authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({
    provider: `faux-pty-${process.pid}`,
    api: 'faux',
    models: [{ id: 'faux-1', reasoning: false }],
    tokensPerSecond: 30,
  });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel(`faux-pty-${process.pid}`, 'faux-1');
  const slowTool = defineTool({
    name: 'slow_probe',
    label: 'Slow probe',
    description: 'Slow deterministic child tool used by the PTY inspector probe.',
    parameters: Type.Object({}),
    execute: async () => {
      const { promise, resolve } = Promise.withResolvers();
      setTimeout(resolve, 600);
      await promise;
      return { content: [{ type: 'text', text: 'P0_SUBAGENT_SLOW_TOOL_DONE' }], details: null };
    },
  });
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'P0_SUBAGENT_CHILD',
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools: ['read', 'slow_probe'], customTools: [slowTool],
    resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), settingsManager: settings,
  });
  const session = created.session;
  run.session = session;
  await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
  session.subscribe((event) => {
    if (event.type === 'tool_execution_start') {
      run.tools.push({ name: event.toolName, phase: 'start' });
      appendTranscript(`[tool] ${event.toolName} start`);
      renderHud(ctx);
      writeCanary(`tool-start-${event.toolName}`);
    } else if (event.type === 'tool_execution_end') {
      const tool = run.tools.find((item) => item.name === event.toolName && item.phase === 'start');
      if (tool) tool.phase = event.isError ? 'error' : 'end';
      appendTranscript(`[tool] ${event.toolName} ${event.isError ? 'error' : 'end'}`);
      renderHud(ctx);
      writeCanary(`tool-end-${event.toolName}`);
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const text = event.message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
      if (text) {
        appendTranscript(`[assistant] ${text}`);
      }
    }
  });

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0_SUBAGENT_FINAL'),
  ]);
  await session.prompt('Run the slow child tool.', { expandPromptTemplates: false });
  await session.waitForIdle();
  run.finalText = session.state.messages
    .filter((message) => message.role === 'assistant')
    .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''))
    .at(-1);
  appendTranscript(`[result] ${run.finalText}`);
  run.state = 'done';
  renderHud(ctx);
  writeCanary('done', run.finalText ?? '');
  session.dispose();
  run.session = null;
}

export default function p0SubagentProbe(pi) {
  pi.on('session_start', (_event, ctx) => {
    run.state = 'idle';
    run.transcript = ['[run] idle'];
    ctx.ui.setWidget('p0-subagent', ['P0_SUBAGENT_IDLE', 'F4 run · F3 inspector']);
  });

  pi.registerShortcut('f4', {
    description: 'P0 run real child session',
    handler: async (ctx) => {
      executeChild(ctx).catch((error) => {
        run.state = 'error';
        appendTranscript(`[error] ${String(error)}`);
        renderHud(ctx);
        writeCanary('error', String(error));
      });
    },
  });

  pi.registerShortcut('f3', {
    description: 'P0 subagent inspector',
    handler: async (ctx) => {
      writeCanary('inspector-open');
      await ctx.ui.custom(
        (_tui, _theme, _keybindings, done) => ({
          render: (width) => {
            const lines = [
              'P0_SUBAGENT_INSPECTOR',
              `run=${run.runId ?? 'none'} state=${run.state} tools=${run.tools.length}`,
              ...run.tools.map((tool) => `tool ${tool.name}: ${tool.phase}`),
              '--- transcript ---',
              ...run.transcript.slice(-12),
            ];
            const limit = Math.max(1, width);
            return lines.map((line) => line.slice(0, limit));
          },
          invalidate: () => {},
          handleInput: (data) => {
            if (data === '\x1b' || data === 'escape') {
              writeCanary('inspector-esc');
              done('closed');
            }
          },
        }),
        { overlay: true },
      );
    },
  });

  pi.on('session_shutdown', () => {
    run.session?.dispose();
    writeCanary('shutdown');
  });
}
