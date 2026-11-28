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
import { createControlRuntime } from '../../src/runtime/control.ts';
import { DurableJournal } from '../../src/runtime/journal.ts';

const canary = process.env.P0_SUBAGENT_CANARY;
const childRoot = process.env.P0_SUBAGENT_ROOT;
const slowMs = Number(process.env.P0_SLOW_MS ?? 600);

const run = {
  runId: null,
  state: 'idle',
  tools: [],
  transcript: [],
  finalText: null,
  session: null,
  stopped: false,
  steers: 0,
  inspectorOpen: false,
  inputUnsubscribe: null,
  runtime: null,
  handle: null,
  commandSeq: 0,
  lastSteerCommandId: null,
  receipts: [],
};

function writeCanary(name, content = name) {
  writeFileSync(`${canary}.${name}`, content, 'utf8');
}

function renderHud(ctx) {
  const lines = [
    `P0_SUBAGENT_${run.state.toUpperCase()}`,
    `run=${run.runId ?? 'none'} tools=${run.tools.length} steers=${run.steers}`,
  ];
  for (const tool of run.tools.slice(-2)) lines.push(`tool=${tool.name}:${tool.phase}`);
  ctx.ui.setWidget('p0-subagent', lines);
}

function appendTranscript(line) {
  run.transcript.push(line);
  if (run.transcript.length > 60) run.transcript.splice(0, run.transcript.length - 60);
}

function disarmEscape() {
  run.inputUnsubscribe?.();
  run.inputUnsubscribe = null;
}

function armEscape(ctx) {
  disarmEscape();
  run.inputUnsubscribe = ctx.ui.onTerminalInput((data) => {
    if (data === '\x1b' && run.state === 'running' && !run.inspectorOpen) {
      void requestStop(ctx, 'escape');
      return { consume: true };
    }
    return undefined;
  });
}

async function requestStop(ctx, reason) {
  if (run.state !== 'running' && run.state !== 'cancelling') return;
  if (run.stopped) return;
  run.stopped = true;
  run.state = 'cancelling';
  appendTranscript(`[stop] requested by ${reason}`);
  renderHud(ctx);
  writeCanary(`stop-request-${reason}`);
  try {
    if (run.runtime !== null && run.handle !== null) {
      const commandId = `cancel-${reason}-${++run.commandSeq}`;
      const receipt = await run.runtime.cancel(run.handle, commandId);
      run.receipts.push(receipt);
      writeCanary(`cancel-receipt-${receipt.state}`, receipt.reason ?? '');
      const snapshot = await run.runtime.waitForTerminal(run.handle);
      writeCanary(`cancel-receipt-${receipt.state}`, receipt.reason ?? '');
      run.state = snapshot.state === 'interrupted' ? 'interrupted' : 'cancelled';
    } else {
      await run.session?.abort();
      run.state = 'cancelled';
    }
  } catch (error) {
    appendTranscript(`[stop] error ${String(error)}`);
    writeCanary('abort-error', String(error));
    run.state = 'interrupted';
  }
  appendTranscript(`[stop] ${run.state} by ${reason}`);
  renderHud(ctx);
  writeCanary(`cancelled-${reason}`);
}

async function steer(ctx) {
  if (run.state !== 'running' || run.session === null || run.runtime === null || run.handle === null) {
    writeCanary('steer-rejected', run.state);
    return;
  }
  const commandId = `steer-${++run.commandSeq}`;
  const receipt = await run.runtime.steer(run.handle, commandId, 'P0_STEER_MESSAGE');
  run.steers += 1;
  run.lastSteerCommandId = commandId;
  run.receipts.push(receipt);
  appendTranscript(`[steer] ${receipt.commandId}:${receipt.state}`);
  renderHud(ctx);
  writeCanary(`steer-receipt-${receipt.state}`, receipt.reason ?? '');
}

async function executeChild(ctx) {
  if (run.state === 'running' || run.state === 'cancelling') return;
  run.runId = randomUUID();
  run.state = 'running';
  run.tools = [];
  run.transcript = [`[run] ${run.runId}`];
  run.finalText = null;
  run.stopped = false;
  run.steers = 0;
  run.runtime = null;
  run.handle = null;
  run.commandSeq = 0;
  run.lastSteerCommandId = null;
  run.receipts = [];
  renderHud(ctx);
  writeCanary('started', run.runId);
  armEscape(ctx);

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
    description: 'Cooperative slow child tool used by the PTY stop/steer probe.',
    parameters: Type.Object({}),
    execute: async (_toolCallId, _params, signal) => {
      const { promise, resolve } = Promise.withResolvers();
      const timer = setTimeout(resolve, slowMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        writeCanary('tool-aborted');
        resolve();
      }, { once: true });
      await promise;
      if (signal?.aborted) {
        return { content: [{ type: 'text', text: 'P0_SUBAGENT_SLOW_TOOL_ABORTED' }], details: null };
      }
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

  const journalRoot = process.env.P0_JOURNAL_ROOT;
  const journal = journalRoot === undefined || journalRoot.length === 0 ? undefined : new DurableJournal(journalRoot);
  const controlRuntime = createControlRuntime(journal === undefined ? {} : { journal });
  run.runtime = controlRuntime;
  run.handle = controlRuntime.spawn({
    task: 'P0 child session',
    executor: {
      abort: () => session.abort(),
      steer: async (message) => {
        const result = await session.steer(message);
        return result === 'delivered' ? 'delivered' : 'queued';
      },
    },
  });
  controlRuntime.subscribe((event) => {
    if (event.snapshot !== undefined) {
      run.state = event.snapshot.state === 'succeeded'
        ? 'done'
        : event.snapshot.state === 'failed'
          ? 'error'
          : event.snapshot.state;
      renderHud(ctx);
    }
    if (event.type === 'control' && event.receipt !== undefined) {
      run.receipts.push(event.receipt);
      appendTranscript(`[control] ${event.receipt.commandId}:${event.receipt.state}`);
      writeCanary(`receipt-${event.receipt.state}`, event.receipt.reason ?? '');
      renderHud(ctx);
    }
    if (event.type === 'terminal') writeCanary('runtime-terminal');
  });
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
      if (text) appendTranscript(`[assistant] ${text}`);
    } else if (event.type === 'message_end' && event.message?.role === 'user') {
      const text = event.message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
      if (text === 'P0_STEER_MESSAGE') {
        appendTranscript('[steer] delivered');
        writeCanary('steer-delivered');
        if (run.runtime !== null && run.handle !== null && run.lastSteerCommandId !== null) {
          run.runtime.noteSteerDelivered(run.handle, run.lastSteerCommandId);
        }
      }
    }
  });

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0_STEER_ACK'),
  ]);
  let promptFailed = false;
  try {
    await session.prompt('Run the slow child tool.', { expandPromptTemplates: false });
    await session.waitForIdle();
  } catch (error) {
    promptFailed = true;
    appendTranscript(`[error] ${String(error)}`);
    writeCanary('prompt-error', String(error));
  } finally {
    run.finalText = session.state.messages
      .filter((message) => message.role === 'assistant')
      .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''))
      .at(-1);
    if (run.stopped) {
      const snapshot = run.runtime !== null && run.handle !== null
        ? run.runtime.inspect(run.handle.runId)
        : undefined;
      run.state = snapshot?.state === 'interrupted' ? 'interrupted' : 'cancelled';
      appendTranscript(`[result] ${run.state}`);
      writeCanary('cancelled');
    } else {
      if (run.runtime !== null && run.handle !== null) {
        try {
          run.runtime.complete(run.handle, promptFailed ? 'failed' : 'succeeded');
        } catch (error) {
          appendTranscript(`[complete] ${String(error)}`);
        }
      }
      if (promptFailed) {
        run.state = 'error';
        appendTranscript('[result] failed');
        writeCanary('failed', run.finalText ?? '');
      } else {
        run.state = 'done';
        appendTranscript(`[result] ${run.finalText}`);
        writeCanary('done', run.finalText ?? '');
      }
    }
    renderHud(ctx);
    disarmEscape();
    run.runtime?.dispose();
    run.runtime = null;
    run.handle = null;
    session.dispose();
    run.session = null;
  }
}

export default function p0SubagentProbe(pi) {
  pi.on('session_start', (_event, ctx) => {
    run.state = 'idle';
    run.transcript = ['[run] idle'];
    ctx.ui.setWidget('p0-subagent', ['P0_SUBAGENT_IDLE', 'F4 run · F5 stop · F6 steer · F3 inspector']);
  });

  pi.registerShortcut('f4', {
    description: 'P0 run real child session',
    handler: async (ctx) => {
      executeChild(ctx).catch((error) => {
        run.state = 'error';
        appendTranscript(`[error] ${String(error)}`);
        renderHud(ctx);
        writeCanary('error', String(error));
        disarmEscape();
      });
    },
  });

  pi.registerShortcut('f5', {
    description: 'P0 stop child session',
    handler: async (ctx) => { await requestStop(ctx, 'shortcut'); },
  });

  pi.registerShortcut('f6', {
    description: 'P0 steer child session',
    handler: async (ctx) => { await steer(ctx); },
  });

  pi.registerShortcut('f3', {
    description: 'P0 subagent inspector',
    handler: async (ctx) => {
      run.inspectorOpen = true;
      writeCanary('inspector-open');
      try {
        await ctx.ui.custom(
          (_tui, _theme, _keybindings, done) => ({
            render: (width) => {
              const lines = [
                'P0_SUBAGENT_INSPECTOR',
                `run=${run.runId ?? 'none'} state=${run.state} tools=${run.tools.length} steers=${run.steers}`,
                ...run.receipts.slice(-4).map((receipt) => `control ${receipt.commandId}: ${receipt.state}`),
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
      } finally {
        run.inspectorOpen = false;
      }
    },
  });

  pi.on('session_shutdown', () => {
    disarmEscape();
    run.session?.dispose();
    writeCanary('shutdown');
  });
}
