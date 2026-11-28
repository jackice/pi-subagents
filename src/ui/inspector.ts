import type { AgentRun } from '../runtime/subagent-service.ts';

export function formatRuntimeInspection(run: AgentRun): string[] {
  return [
    `runId: ${run.runId}`,
    `attemptId: ${run.attemptId}`,
    `agent: ${run.agentId}`,
    `mode: ${run.mode}`,
    `state: ${run.state}`,
    `cwd: ${run.cwd}`,
    `tools: ${run.tools.join(', ')}`,
    `task: ${run.task.slice(0, 500)}`,
    `usage: ${JSON.stringify(run.usage)}`,
    `cleanup: ${run.cleanup}`,
    ...(run.lastTool === undefined ? [] : [`lastTool: ${run.lastTool}`]),
    ...(run.sessionPath === undefined ? [] : [`sessionPath: ${run.sessionPath}`]),
    ...(run.parentRunId === undefined ? [] : [`parentRunId: ${run.parentRunId}`]),
    ...(run.reusedFrom === undefined ? [] : [`reusedFrom: ${run.reusedFrom.runId}/${run.reusedFrom.attemptId}`]),
    ...(run.output === undefined ? [] : [`output: ${run.output.slice(0, 2000)}`]),
    ...(run.structured === undefined ? [] : [`structured: ${JSON.stringify(run.structured).slice(0, 2000)}`]),
    ...(run.error === undefined ? [] : [`error: ${run.error}`]),
  ];
}

export interface InspectorTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

export interface InspectorUi {
  custom(factory: (tui: InspectorTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    dispose?(): void;
  }, options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } }): Promise<unknown>;
}

export async function showInspector(
  ui: InspectorUi,
  title: string,
  lines: readonly string[] | (() => readonly string[]),
): Promise<void> {
  await ui.custom((tui, _theme, _keybindings, done) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    let scroll = 0;
    let query = '';
    let searching = false;
    const close = (value: unknown) => {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      done(value);
    };
    timer = setInterval(() => {
      if (!closed) tui.requestRender();
    }, 1000);
    timer.unref?.();
    return {
      render: (width) => {
        const all = typeof lines === 'function' ? lines() : lines;
        const source = query.length === 0 ? all : all.filter((line) => line.toLowerCase().includes(query.toLowerCase()));
        const rows = Math.max(5, (tui.terminal?.rows ?? 30) - 6);
        const maxScroll = Math.max(0, source.length - rows);
        if (scroll > maxScroll) scroll = maxScroll;
        const visible = source.slice(scroll, scroll + rows);
        const header = `${title}${query.length === 0 ? '' : `  [filter: ${query}]`}  (${source.length} lines)`;
        const footer = searching ? `Search: ${query}_  Enter apply · Esc clear` : '↑↓ scroll · PgUp/PgDn · / search · Esc close · live';
        const body = visible.length === 0 ? ['(no matching lines)'] : visible;
        return [header, '', ...body, '', footer].map((line) => line.slice(0, Math.max(1, width)));
      },
      invalidate: () => {},
      handleInput: (data) => {
        if (searching) {
          if (data === '\x1b') { searching = false; query = ''; scroll = 0; return; }
          if (data === '\r' || data === '\n') { searching = false; return; }
          if (data === '\x7f') { query = query.slice(0, -1); scroll = 0; return; }
          if (!data.startsWith('\x1b') && data >= ' ') { query += data; scroll = 0; }
          return;
        }
        if (data.startsWith('\x1b\x1b')) { close('closed'); return; }
        if (data === '\x1b' || data === 'escape' || data === '\x03') {
          if (query.length > 0) { query = ''; scroll = 0; return; }
          close('closed');
          return;
        }
        if (data === '/') { searching = true; query = ''; scroll = 0; return; }
        if (data === '\x1b[A') { scroll = Math.max(0, scroll - 1); return; }
        if (data === '\x1b[B') { scroll += 1; return; }
        if (data === '\x1b[5~') { scroll = Math.max(0, scroll - 10); return; }
        if (data === '\x1b[6~') { scroll += 10; return; }
        if (data === '\x1b[H' || data === '\x1b[1~') { scroll = 0; return; }
        if (data === '\x1b[F' || data === '\x1b[4~') { scroll = Number.MAX_SAFE_INTEGER; }
      },
      dispose: () => {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
        closed = true;
      },
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '90%' } });
}
