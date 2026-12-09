import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const logFile = process.env.H5_LOG;
function log(event: string, detail: Record<string, unknown> = {}): void {
  if (logFile === undefined) return;
  appendFileSync(logFile, `${JSON.stringify({ at: Date.now(), event, ...detail })}\n`);
}

function newestSession(): string | undefined {
  const root = process.env.H5_SESSIONS;
  if (root === undefined) return undefined;
  let newest: { file: string; mtimeMs: number } | undefined;
  const walk = (dir: string): void => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const info = statSync(file);
        if (info.isDirectory()) { walk(file); continue; }
        if (!name.endsWith('.jsonl')) continue;
        if (newest === undefined || info.mtimeMs > newest.mtimeMs) newest = { file, mtimeMs: info.mtimeMs };
      } catch { /* ignore */ }
    }
  };
  walk(root);
  return newest?.file;
}

function newestRun(): { runId?: string; attemptId?: string; state?: string; sessionPath?: string; observation?: { sessionPath?: string } } | undefined {
  const root = process.env.H5_RUNS;
  if (root === undefined) return undefined;
  let newest: { file: string; mtimeMs: number } | undefined;
  const walk = (dir: string): void => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const info = statSync(file);
        if (info.isDirectory()) { walk(file); continue; }
        if (name !== 'run.json') continue;
        if (newest === undefined || info.mtimeMs > newest.mtimeMs) newest = { file, mtimeMs: info.mtimeMs };
      } catch { /* ignore */ }
    }
  };
  walk(root);
  if (newest === undefined) return undefined;
  try {
    const run = JSON.parse(readFileSync(newest.file, 'utf8'));
    if (run.observation === undefined) {
      try {
        const observation = JSON.parse(readFileSync(path.join(path.dirname(newest.file), 'observation.json'), 'utf8'));
        run.observation = observation;
      } catch { /* no observation file */ }
    }
    return run;
  } catch { return undefined; }
}

function attemptCount(runId: string | undefined): number {
  if (runId === undefined) return 0;
  try { return readdirSync(path.join(process.env.H5_RUNS ?? '', runId, 'attempts')).length; } catch { return 0; }
}

function transcriptLines(): string[] {
  const file = newestSession();
  if (file === undefined) return ['H5_TRANSCRIPT_PROBE', 'FILE=none'];
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return ['H5_TRANSCRIPT_PROBE', 'FILE=unreadable']; }
  const lines = raw.split('\n').filter((line) => line.trim().length > 0);
  const read = raw.includes('"read"') || raw.includes('h5-child-read');
  const tool = raw.includes('toolCall') || raw.includes('tool_call');
  const run = newestRun();
  const bound = run?.observation?.sessionPath;
  return [
    'H5_TRANSCRIPT_PROBE',
    `FILE=${path.basename(bound ?? file)}`,
    `BOUND=${bound === undefined ? 'no' : 'yes'}`,
    `LINES=${lines.length}`,
    `HAS_READ=${read ? 'true' : 'false'}`,
    `HAS_TOOL=${tool ? 'true' : 'false'}`,
    `RUN=${run?.runId ?? 'none'}`,
    `ATTEMPT=${run?.attemptId ?? 'none'}`,
    `STATE=${run?.state ?? 'none'}`,
    `SESSIONPATH=${run?.sessionPath === undefined ? 'no' : 'yes'}`,
    `OBSERVATION=${bound === undefined ? 'no' : 'yes'}`,
    `ATTEMPTS=${attemptCount(run?.runId)}`,
  ];
}

interface ProbeComponent {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  invalidate(): void;
  dispose?(): void;
}

export default function h5BusyProbe(pi: ExtensionAPI): void {
  const background = process.env.H5_MODE === 'background';
  const faux = fauxProvider({ provider: 'h5', api: 'faux', models: [{ id: 'local', reasoning: false }], tokensPerSecond: 5 });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('task', {
      action: 'run', goal: 'H5 busy probe', mode: background ? 'background' : 'foreground',
      tasks: [{ agent: 'h5-worker', task: background ? 'detached slow task' : 'child slow task', name: 'SlowChild' }],
    }, { id: 'h5-task-call' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(background ? 'H5_BG_DONE' : 'H5_PARENT_DONE'),
  ]);
  pi.registerProvider(faux.provider);

  pi.on('tool_execution_start', (event) => log('tool_start', { tool: event.toolName }));
  pi.on('tool_execution_end', (event) => log('tool_end', { tool: event.toolName, error: event.isError === true, run: newestRun() ?? null }));
  pi.on('agent_start', () => log('agent_start'));
  pi.on('agent_end', () => log('agent_end'));

  pi.registerCommand('h5-branch', {
    description: 'Open viewer then navigate the session tree',
    handler: async (_args, ctx) => {
      const before = ctx.sessionManager.getBranch().map((entry) => entry.id);
      const target = before[0];
      if (target === undefined) return;
      if (!ctx.hasUI) return;
      await ctx.ui.custom((tui, _theme, _kb, done): ProbeComponent => {
        let closed = false;
        setTimeout(() => {
          void ctx.navigateTree(target, { summarize: false }).then(() => {
            if (!closed) tui.requestRender();
          });
        }, 600).unref?.();
        return {
          render: () => {
            const now = ctx.sessionManager.getBranch().map((entry) => entry.id);
            const continuing = now.length >= before.length && before.every((id, index) => now[index] === id);
            if (!continuing) return ['H5_BRANCH_CHANGED', 'Esc: close'];
            return ['H5_BRANCH_READY', 'Esc: close'];
          },
          invalidate: () => {},
          handleInput: (data) => {
            if (data === '\x1b' || data === 'escape') { if (!closed) { closed = true; done('closed'); } }
          },
          dispose: () => { closed = true; },
        };
      }, { overlay: true, overlayOptions: { width: '80%', maxHeight: '80%' } });
    },
  });

  pi.registerShortcut('alt+g' as never, {
    description: 'H5 busy overlay probe',
    handler: async (ctx) => {
      if (!ctx.hasUI) return;
      log('shortcut_open', { leaf: ctx.sessionManager?.getLeafId?.() ?? null });
      let page: 'hub' | 'transcript' = 'hub';
      await ctx.ui.custom((tui, _theme, _kb, done): ProbeComponent => {
        let closed = false;
        const close = () => { if (!closed) { closed = true; log('shortcut_close'); done('closed'); } };
        return {
          render: () => (page === 'hub'
            ? ['H5_BUSY_OVERLAY', 't: open transcript probe · Esc: close']
            : [...transcriptLines(), 'r: refresh · Esc: back']),
          invalidate: () => {},
          handleInput: (data) => {
            if (data === 't' || data === 'T') { page = 'transcript'; log('probe_transcript', { session: newestSession() ?? null }); tui.requestRender(); return; }
            if (data === 'r' || data === 'R') { log('probe_refresh'); tui.requestRender(); return; }
            if (data === '\x1b' || data === 'escape') {
              if (page === 'transcript') { page = 'hub'; tui.requestRender(); return; }
              close();
            }
          },
          dispose: () => { closed = true; },
        };
      }, { overlay: true, overlayOptions: { width: '80%', maxHeight: '80%' } });
    },
  });
}
