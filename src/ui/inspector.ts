import type { AgentRun } from '../runtime/subagent-service.ts';
import { bold, displayWidth, highlightText, muted, singleLine, statusColor, truncate, wrapLines, type HighlightMode, type UiTheme } from './format.ts';
import { formatUsage, isMissingExecution, statePresentation } from './projection.ts';

function reviewLine(run: AgentRun): string {
  if (run.verdict !== undefined) return `review: ${run.verdict.toUpperCase()}`;
  if (run.structured !== undefined) return 'review: unverified (structured result has no valid verdict)';
  return 'review: unverified';
}

export function formatRuntimeInspection(run: AgentRun): string[] {
  return [
    `runId: ${run.runId}`,
    `attemptId: ${run.attemptId}`,
    `agent: ${run.agentId}`,
    `mode: ${run.mode}`,
    `state: ${isMissingExecution(run.availability, run.error, run.startedAt) ? 'unavailable' : run.state}`,
    `cwd: ${run.cwd}`,
    `tools: ${run.tools.join(', ')}`,
    `task: ${truncate(singleLine(run.task), 500)}`,
    `usage: ${formatUsage(run.usage)}`,
    `cleanup: ${run.cleanup}`,
    reviewLine(run),
    ...(run.availability === undefined ? [] : [`availability: ${run.availability}`]),
    ...(statePresentation(run.state, run.availability).label === 'disconnected' ? ['observation: disconnected'] : []),
    ...(run.nodeId === undefined ? [] : [`nodeId: ${run.nodeId}`]),
    ...(run.reuseKey === undefined ? [] : [`reuseKey: ${run.reuseKey}`]),
    ...(run.lastTool === undefined ? [] : [`lastTool: ${run.lastTool}`]),
    ...(run.sessionPath === undefined ? [] : [`sessionPath: ${run.sessionPath}`]),
    ...(run.parentRunId === undefined ? [] : [`parentRunId: ${run.parentRunId}`]),
    ...(run.reusedFrom === undefined ? [] : [`reusedFrom: ${run.reusedFrom.runId}/${run.reusedFrom.attemptId}`]),
    ...(run.output === undefined ? [] : [`output: ${truncate(singleLine(run.output), 2000)}`]),
    ...(run.structured === undefined ? [] : [`structured: ${truncate(JSON.stringify(run.structured), 2000)}`]),
    ...(run.error === undefined ? [] : [`error: ${singleLine(run.error)}`]),
  ];
}

export interface InspectorTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

function highlight(line: string, query: string, theme: UiTheme | undefined, mode: HighlightMode): string {
  if (query.length === 0) return line;
  const wrap = (text: string) => highlightText(theme, mode, text);
  const lower = line.toLowerCase();
  const needle = query.toLowerCase();
  let result = '';
  let offset = 0;
  for (;;) {
    const index = lower.indexOf(needle, offset);
    if (index === -1) {
      result += line.slice(offset);
      return result;
    }
    result += line.slice(offset, index) + wrap(line.slice(index, index + query.length));
    offset = index + query.length;
  }
}

export interface InspectorUi {
  custom(factory: (tui: InspectorTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    dispose?(): void;
  }, options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } }): Promise<unknown>;
}

export interface InspectorOptions {
  highlight?: HighlightMode;
  isCurrent?: () => boolean;
  /** 仅在明确需要实时刷新时开启；静态页面不轮询。 */
  live?: boolean;
}

export async function showInspector(
  ui: InspectorUi,
  title: string,
  lines: readonly string[] | (() => readonly string[]),
  options: InspectorOptions = {},
): Promise<void> {
  await ui.custom((tui, theme, _keybindings, done) => {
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
    if (options.live === true) {
      timer = setInterval(() => {
        if (!closed) tui.requestRender();
      }, 1000);
      timer.unref?.();
    }
    return {
      render: (width) => {
        if (options.isCurrent?.() === false) return [truncate('Run unavailable: session branch changed.', width)];
        const all = typeof lines === 'function' ? lines() : lines;
        const source = query.length === 0 ? all : all.filter((line) => line.toLowerCase().includes(query.toLowerCase()));
        const rows = Math.max(5, (tui.terminal?.rows ?? 30) - 6);
        const wrapped = wrapLines(source, Math.max(1, width - 2));
        const maxScroll = Math.max(0, wrapped.length - rows);
        if (scroll > maxScroll) scroll = maxScroll;
        const visible = wrapped.slice(scroll, scroll + rows);
        const header = truncate(`${bold(theme ?? {}, title)}${query.length === 0 ? '' : `  [filter: ${query}]`}  (${source.length} lines)`, width);
        const footer = searching ? `Search: ${query}_  Enter apply · Esc clear` : `↑↓ scroll · PgUp/PgDn · / search · Esc close${options.live === true ? ' · live' : ''}`;
        const body = visible.length === 0
          ? ['(no matching lines)']
          : visible.map((line) => {
            const match = line.match(/^state:\s*(\S+)/);
            const styled = match === null || match[1] === undefined
              ? line
              : line.replace(match[1], statusColor(theme ?? {}, match[1], match[1]));
            return highlight(styled, query, theme as UiTheme | undefined, options.highlight ?? 'inverse');
          });
        return [header, '', ...body, '', truncate(muted(theme ?? {}, footer), width)];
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
