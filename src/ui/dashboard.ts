import { DASHBOARD_COLORS, type DashboardSort, type ThemeColor } from '../definitions/ui-settings.ts';
import type { AgentRun } from '../runtime/subagent-service.ts';
import { bold, displayWidth, muted, pad, truncate, wrapLines, type UiTheme } from './format.ts';
import { formatRuntimeInspection } from './inspector.ts';

export interface DashboardTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

export interface DashboardUi {
  custom(factory: (tui: DashboardTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    dispose?(): void;
  }, options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } }): Promise<unknown>;
}

export interface DashboardActions {
  onCancel?: (runId: string) => Promise<string>;
  onSteer?: (runId: string, message: string) => Promise<string>;
}

export interface DashboardOptions {
  sort?: DashboardSort;
  colors?: Readonly<Record<string, ThemeColor>>;
}

const STATE_ORDER: Readonly<Record<string, number>> = {
  running: 0,
  starting: 1,
  queued: 2,
  cancelling: 3,
  succeeded: 4,
  failed: 5,
  cancelled: 6,
  interrupted: 7,
};

type Focus = 'runs' | 'details';
type Mode = 'browse' | 'search' | 'confirm-cancel' | 'steer';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const STEERABLE = new Set(['starting', 'running']);

function statusIcon(state: string): string {
  if (state === 'succeeded') return '✓';
  if (state === 'failed') return '✗';
  if (state === 'cancelled') return '−';
  if (state === 'running') return '●';
  if (state === 'queued' || state === 'starting') return '○';
  if (state === 'cancelling') return '◐';
  return '!';
}

export async function showDashboard(
  ui: DashboardUi,
  title: string,
  loadRuns: () => readonly AgentRun[],
  actions: DashboardActions = {},
  options: DashboardOptions = {},
): Promise<void> {
  let sort: DashboardSort = options.sort ?? 'time';
  await ui.custom((tui, theme, _keybindings, done) => {
    let selected = 0;
    let detailScroll = 0;
    let focus: Focus = 'runs';
    let mode: Mode = 'browse';
    let query = '';
    let actionInput = '';
    let actionMessage = '';
    let actionBusy = false;
    let closed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const close = (value: unknown) => {
      if (closed) return;
      closed = true;
      stop();
      done(value);
    };
    timer = setInterval(() => {
      if (!closed) tui.requestRender();
    }, 1000);
    timer.unref?.();
    const filtered = () => {
      const runs = loadRuns();
      if (query.length === 0) return [...runs];
      const needle = query.toLowerCase();
      return runs.filter((run) => `${run.runId} ${run.agentId} ${run.state} ${run.output ?? ''}`.toLowerCase().includes(needle));
    };
    const ordered = () => {
      const runs = filtered();
      if (sort === 'agent') runs.sort((a, b) => a.agentId.localeCompare(b.agentId) || b.queuedAt - a.queuedAt);
      else if (sort === 'state') runs.sort((a, b) => (STATE_ORDER[a.state] ?? 99) - (STATE_ORDER[b.state] ?? 99) || b.queuedAt - a.queuedAt);
      return runs;
    };
    const clamp = () => {
      const runs = ordered();
      if (runs.length === 0) selected = 0;
      else selected = Math.max(0, Math.min(selected, runs.length - 1));
    };
    const performCancel = async (run: AgentRun) => {
      if (actions.onCancel === undefined) { actionMessage = 'cancel is unavailable'; return; }
      actionBusy = true;
      actionMessage = `cancelling ${run.runId.slice(0, 8)}…`;
      tui.requestRender();
      try {
        actionMessage = `cancel: ${await actions.onCancel(run.runId)}`;
      } catch (error) {
        actionMessage = `cancel failed: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        actionBusy = false;
        tui.requestRender();
      }
    };
    const performSteer = async (run: AgentRun, message: string) => {
      if (actions.onSteer === undefined) { actionMessage = 'steer is unavailable'; return; }
      actionBusy = true;
      actionMessage = `steering ${run.runId.slice(0, 8)}…`;
      tui.requestRender();
      try {
        actionMessage = `steer: ${await actions.onSteer(run.runId, message)}`;
      } catch (error) {
        actionMessage = `steer failed: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        actionBusy = false;
        tui.requestRender();
      }
    };
    const renderPane = (width: number): string[] => {
      const runs = ordered();
      clamp();
      const rows = Math.max(4, (tui.terminal?.rows ?? 30) - 7);
      const narrow = width < 64;
      const listWidth = narrow ? Math.max(1, Math.min(width, 42)) : Math.max(20, Math.min(42, Math.floor(width * 0.32)));
      const detailWidth = narrow ? Math.max(1, width) : Math.max(10, width - listWidth - 3);
      const listStart = Math.max(0, selected - rows + 1);
      const runLines = runs.slice(listStart, listStart + rows).map((run, offset) => {
        const index = listStart + offset;
        const marker = index === selected ? '>' : ' ';
        const text = `${marker} ${run.runId.slice(0, 8)} ${pad(truncate(run.agentId, 12), 12)} ${statusIcon(run.state)} ${run.state}`;
        const row = pad(truncate(text, listWidth), listWidth);
        const color = (options.colors ?? DASHBOARD_COLORS)[run.state];
        return color === undefined ? row : (theme as UiTheme | undefined)?.fg?.(color, row) ?? row;
      });
      while (runLines.length < rows) runLines.push(' '.repeat(listWidth));
      const run = runs[selected];
      const detailLines = run === undefined
        ? ['No runs.']
        : wrapLines(formatRuntimeInspection(run), detailWidth);
      const maxDetail = Math.max(0, detailLines.length - rows);
      if (detailScroll > maxDetail) detailScroll = maxDetail;
      const visibleDetails = detailLines.slice(detailScroll, detailScroll + rows);
      const paneLines: string[] = [];
      if (narrow) {
        const visible = focus === 'details' ? visibleDetails : runLines;
        for (let index = 0; index < rows; index += 1) paneLines.push(truncate(visible[index] ?? '', width));
      } else {
        for (let index = 0; index < rows; index += 1) {
          const left = runLines[index] ?? ' '.repeat(listWidth);
          const right = truncate(visibleDetails[index] ?? '', Math.max(0, detailWidth));
          const combined = `${left} │ ${right}`;
          paneLines.push(displayWidth(combined) > width ? truncate(combined, width) : combined);
        }
      }
      const titleText = narrow ? `${title} ${runs.length} ${focus}` : `${bold(theme as UiTheme ?? {}, title)}  ${runs.length} runs  focus=${focus}${query.length === 0 ? '' : `  filter=${query}`}`;
      const header = truncate(titleText, width);
      const selectedRun = runs[selected];
      const hints = mode === 'search'
        ? `Filter: ${query}_  Enter apply · Esc clear`
        : mode === 'confirm-cancel'
          ? `Cancel ${selectedRun?.runId.slice(0, 8) ?? '?'}?  y confirm · n/Esc cancel`
          : mode === 'steer'
            ? `Steer ${selectedRun?.runId.slice(0, 8) ?? '?'}: ${actionInput}_  Enter send · Esc cancel`
            : `↑/↓ select/scroll · Tab pane · PgUp/PgDn details · o sort (${sort}) · / filter · c cancel · s steer · q close · live`;
      const lines = [header, '─'.repeat(Math.max(1, width)), ...paneLines, truncate(muted(theme as UiTheme ?? {}, hints), width)];
      if (actionMessage.length > 0) lines.push(muted(theme as UiTheme ?? {}, actionMessage));
      return lines.map((line) => (displayWidth(line) > width ? truncate(line, width) : line));
    };
    return {
      render: renderPane,
      invalidate: () => {},
      handleInput: (data) => {
        if (mode === 'search') {
          if (data === '\x1b') { mode = 'browse'; query = ''; selected = 0; detailScroll = 0; return; }
          if (data === '\r' || data === '\n') { mode = 'browse'; return; }
          if (data === '\x7f') { query = query.slice(0, -1); selected = 0; detailScroll = 0; return; }
          if (!data.startsWith('\x1b') && data >= ' ') { query += data; selected = 0; detailScroll = 0; }
          return;
        }
        if (mode === 'confirm-cancel') {
          if (data === 'y' || data === 'Y') {
            mode = 'browse';
            const run = ordered()[selected];
            if (run !== undefined && !TERMINAL.has(run.state) && !actionBusy) void performCancel(run);
            return;
          }
          if (data === 'n' || data === 'N' || data === '\x1b' || data === 'escape') { mode = 'browse'; return; }
          return;
        }
        if (mode === 'steer') {
          if (data === '\x1b' || data === 'escape') { mode = 'browse'; actionInput = ''; return; }
          if (data === '\r' || data === '\n') {
            const run = ordered()[selected];
            const message = actionInput.trim();
            mode = 'browse';
            actionInput = '';
            if (run !== undefined && message.length > 0 && STEERABLE.has(run.state) && !actionBusy) void performSteer(run, message);
            return;
          }
          if (data === '\x7f') { actionInput = actionInput.slice(0, -1); return; }
          if (!data.startsWith('\x1b') && data >= ' ') { actionInput += data; }
          return;
        }
        if (data.startsWith('\x1b\x1b')) { close('closed'); return; }
        if (data === 'q' || data === '\x03' || data === '\x1b' || data === 'escape') {
          if (query.length > 0) { query = ''; selected = 0; detailScroll = 0; return; }
          close('closed');
          return;
        }
        if (data === '\t') { focus = focus === 'runs' ? 'details' : 'runs'; return; }
        if (data === '/') { mode = 'search'; query = ''; selected = 0; detailScroll = 0; return; }
        if (data === 'o' || data === 'O') {
          sort = sort === 'time' ? 'agent' : sort === 'agent' ? 'state' : 'time';
          selected = 0;
          detailScroll = 0;
          return;
        }
        if ((data === 'c' || data === 'C') && !actionBusy) {
          const run = ordered()[selected];
          if (run !== undefined && !TERMINAL.has(run.state)) mode = 'confirm-cancel';
          return;
        }
        if ((data === 's' || data === 'S') && !actionBusy) {
          const run = ordered()[selected];
          if (run !== undefined && STEERABLE.has(run.state)) { mode = 'steer'; actionInput = ''; }
          return;
        }
        if (focus === 'runs') {
          if (data === '\x1b[A' || data === 'k') { selected = Math.max(0, selected - 1); detailScroll = 0; }
          else if (data === '\x1b[B' || data === 'j') { selected += 1; detailScroll = 0; }
          else if (data === '\x1b[5~') { selected = Math.max(0, selected - 10); detailScroll = 0; }
          else if (data === '\x1b[6~') { selected += 10; detailScroll = 0; }
          else if (data === '\r' || data === '\n') focus = 'details';
        } else {
          if (data === '\x1b[A' || data === 'k') detailScroll = Math.max(0, detailScroll - 1);
          else if (data === '\x1b[B' || data === 'j') detailScroll += 1;
          else if (data === '\x1b[5~') detailScroll = Math.max(0, detailScroll - 10);
          else if (data === '\x1b[6~') detailScroll += 10;
          else if (data === '\r' || data === '\n') focus = 'runs';
        }
      },
      dispose: stop,
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '90%' } });
}
