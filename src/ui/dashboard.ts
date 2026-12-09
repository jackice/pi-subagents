import { randomUUID } from 'node:crypto';
import { DASHBOARD_COLORS, type DashboardSort, type ThemeColor } from '../definitions/ui-settings.ts';
import type { AgentRun } from '../runtime/subagent-service.ts';
import type { ControlKind, ControlState, ControlTarget } from '../storage/control-store.ts';
import { bold, displayWidth, muted, pad, truncate, wrapLines, type UiTheme } from './format.ts';
import { formatRuntimeInspection } from './inspector.ts';
import { statePresentation, type DelegationViewModel } from './projection.ts';

export interface DashboardTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

export interface DashboardComponent {
  render(width: number): readonly string[];
  invalidate(): void;
  handleInput?(data: string): void;
  dispose?(): void;
}

export interface DashboardUi {
  custom(
    factory: (tui: DashboardTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => DashboardComponent,
    options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } },
  ): Promise<unknown>;
}

export interface DashboardControlIntent {
  readonly ref: ControlTarget;
  readonly scopeToken: string;
  readonly commandId: string;
}

export interface DashboardControlReceipt {
  readonly state: ControlState;
  readonly reason?: string;
}

export interface DashboardActions {
  scopeToken?: () => string | undefined;
  onCancel?: (intent: DashboardControlIntent) => Promise<DashboardControlReceipt>;
  onSteer?: (intent: DashboardControlIntent, message: string) => Promise<DashboardControlReceipt>;
}

export interface DashboardOptions {
  sort?: DashboardSort;
  colors?: Readonly<Record<string, ThemeColor>>;
  groups?: (runs: readonly AgentRun[]) => readonly DelegationViewModel[];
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

interface MemberRow {
  kind: 'member';
  run: AgentRun | undefined;
  label: string;
  state: string;
  availability: 'known' | 'unknown';
  itemIndex?: number;
}

type DashboardRow = MemberRow | { kind: 'group'; goal: string; context: string };

type PendingControl = {
  intent: DashboardControlIntent;
  rejection?: string;
} & (
  | { kind: 'cancel'; send: NonNullable<DashboardActions['onCancel']> }
  | { kind: 'steer'; send: NonNullable<DashboardActions['onSteer']>; input: string }
);

function attemptKey(ref: ControlTarget): string {
  return `${ref.runId}\0${ref.attemptId}`;
}

function rowMatches(rows: readonly DashboardRow[], key?: string): number {
  return rows.findIndex((row) => row.kind === 'member' && row.run !== undefined && (key === undefined || attemptKey(row.run) === key));
}

function runMatches(run: AgentRun, needle: string): boolean {
  return `${run.runId} ${run.attemptId} ${run.agentId} ${run.state} ${run.availability ?? ''} ${run.task} ${run.output ?? ''}`.toLowerCase().includes(needle);
}

function controlBlocker(kind: ControlKind, row: DashboardRow | undefined): string | undefined {
  if (row?.kind !== 'member' || row.run === undefined) return 'attempt is no longer visible';
  if (row.availability !== 'known' || row.run.availability === 'unknown') return 'attempt is unavailable';
  const { state } = row.run;
  if (row.state !== state) return 'attempt state is unavailable';
  if (state === 'starting' || state === 'running' || (kind === 'cancel' && state === 'queued')) return undefined;
  return `attempt is ${state}`;
}

function dashboardRows(
  runs: readonly AgentRun[],
  groups: DashboardOptions['groups'],
  sort: DashboardSort,
  needle: string,
): DashboardRow[] {
  if (groups === undefined) {
    const rows = needle === '' ? [...runs] : runs.filter((run) => runMatches(run, needle));
    if (sort === 'agent') rows.sort((a, b) => a.agentId.localeCompare(b.agentId) || b.queuedAt - a.queuedAt);
    else if (sort === 'state') rows.sort((a, b) => (STATE_ORDER[a.state] ?? 99) - (STATE_ORDER[b.state] ?? 99) || b.queuedAt - a.queuedAt);
    return rows.map((run) => ({ kind: 'member', run, label: run.agentId, state: run.state, availability: run.availability ?? 'known' }));
  }

  const authorized = new Map(runs.map((run) => [attemptKey(run), run]));
  const visibleGroups: Array<{ group: DelegationViewModel; members: MemberRow[]; agent: string; state: number }> = [];
  for (const group of groups(runs)) {
    const members = [...group.members].sort((a, b) => a.itemIndex - b.itemIndex);
    const matchesGroup = needle === '' || `${group.goal} ${group.mode} ${group.key}`.toLowerCase().includes(needle);
    const visible: MemberRow[] = [];
    let groupState = 99;
    for (const member of members) {
      const run = member.ref === undefined ? undefined : authorized.get(attemptKey(member.ref));
      const availability = run === undefined || run.availability === 'unknown' ? 'unknown' : member.availability;
      if (!matchesGroup
        && !`${member.name ?? ''} ${member.agentId} ${member.task} ${member.state} ${availability}`.toLowerCase().includes(needle)
        && (run === undefined || !runMatches(run, needle))) continue;
      const label = member.name || member.agentId || run?.agentId || '—';
      visible.push({ kind: 'member', run, label, state: member.state, availability, itemIndex: member.itemIndex });
      if (availability === 'known') groupState = Math.min(groupState, STATE_ORDER[member.state] ?? 99);
    }
    if (matchesGroup || visible.length > 0) {
      visibleGroups.push({ group, members: visible, agent: members[0]?.agentId || members[0]?.name || '', state: groupState });
    }
  }
  visibleGroups.sort((a, b) => (
    sort === 'agent' ? a.agent.localeCompare(b.agent)
      : sort === 'state' ? a.state - b.state
        : b.group.createdAt - a.group.createdAt
  ) || a.group.key.localeCompare(b.group.key));
  const rows: DashboardRow[] = [];
  for (const { group, members } of visibleGroups) {
    const count = needle === '' ? `${members.length}` : `${members.length}/${group.members.length}`;
    const context = `${count} · ${group.mode}${group.association === 'admission' ? '' : ` · ${group.association}`}`;
    rows.push({ kind: 'group', goal: group.goal, context });
    for (const member of members) rows.push(member);
  }
  return rows;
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
    let selectedKey: string | undefined;
    let detailScroll = 0;
    let focus: Focus = 'runs';
    let searching = false;
    let query = '';
    let pending: PendingControl | undefined;
    let actionMessage = '';
    let actionBusy = false;
    let closed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const dispose = () => {
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const close = (value: unknown) => {
      if (closed) return;
      dispose();
      done(value);
    };
    timer = setInterval(() => {
      if (!closed) tui.requestRender();
    }, 1000);
    timer.unref?.();
    const view = () => dashboardRows(loadRuns(), options.groups, sort, query.toLowerCase());
    const attemptBlocker = (control: PendingControl, rows: readonly DashboardRow[]) =>
      controlBlocker(control.kind, rows[rowMatches(rows, attemptKey(control.intent.ref))]);
    const submit = async (control: PendingControl) => {
      const { intent, kind } = control;
      const message = control.kind === 'steer' ? control.input.trim() : '';
      if (control.kind === 'steer' && message === '' && control.rejection === undefined) return;
      pending = undefined;
      const reason = control.rejection
        ?? attemptBlocker(control, view())
        ?? (actions.scopeToken?.() !== intent.scopeToken ? 'scope changed' : undefined);
      if (reason !== undefined) {
        actionMessage = `${kind}: rejected · ${reason}`;
        return;
      }
      // 消费待确认命令并占用操作位，再派发；重复输入不重发同一命令。
      actionBusy = true;
      actionMessage = `${kind}: submitting…`;
      try {
        const result = control.kind === 'cancel' ? control.send(intent) : control.send(intent, message);
        if (!closed) tui.requestRender();
        const { state, reason } = await result;
        if (!closed) actionMessage = `${kind}: ${state}${reason === undefined ? '' : ` · ${reason}`}`;
      } catch (error) {
        if (!closed) actionMessage = `${kind}: unknown · ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        actionBusy = false;
        if (!closed) tui.requestRender();
      }
    };
    const renderPane = (width: number): string[] => {
      if (closed) return [];
      const entries = view();
      if (pending !== undefined && pending.rejection === undefined) {
        const reason = attemptBlocker(pending, entries);
        if (reason !== undefined) pending.rejection = reason;
      }
      const exact = rowMatches(entries, selectedKey);
      const selected = exact < 0 ? rowMatches(entries) : exact;
      const selectedRow = entries[selected];
      const run = selectedRow?.kind === 'member' ? selectedRow.run : undefined;
      const currentKey = run === undefined ? undefined : attemptKey(run);
      if (!searching && selectedKey !== currentKey) {
        selectedKey = currentKey;
        detailScroll = 0;
      }
      const rows = Math.max(4, (tui.terminal?.rows ?? 30) - 7);
      const narrow = width < 64;
      const listWidth = narrow ? Math.max(1, Math.min(width, 42)) : Math.max(20, Math.min(42, Math.floor(width * 0.32)));
      const detailWidth = narrow ? Math.max(1, width) : Math.max(10, width - listWidth - 3);
      const listStart = Math.max(0, selected - rows + 1);
      const runLines = entries.slice(listStart, listStart + rows).map((entry, offset) => {
        if (entry.kind === 'group') {
          const goalWidth = listWidth - displayWidth(entry.context) - 3;
          const title = goalWidth > 0 ? `  ${truncate(entry.goal, goalWidth)} ${entry.context}` : `  ${entry.context}`;
          return pad(truncate(title, listWidth), listWidth);
        }
        const marker = listStart + offset === selected ? '>' : ' ';
        const { icon, terminal, label: presented } = statePresentation(entry.state, entry.availability);
        const state = entry.availability === 'unknown' && !terminal && presented !== 'disconnected' ? 'unknown' : presented;
        const label = entry.itemIndex === undefined
          ? `${entry.run?.runId.slice(0, 8) ?? '—'} ${pad(truncate(entry.label, 12), 12)}`
          : `${entry.itemIndex + 1}. ${entry.label}`;
        const text = `${marker} ${label} ${icon} ${state}`;
        const row = pad(truncate(text, listWidth), listWidth);
        const color = (options.colors ?? DASHBOARD_COLORS)[state];
        return color === undefined ? row : (theme as UiTheme | undefined)?.fg?.(color, row) ?? row;
      });
      while (runLines.length < rows) runLines.push(' '.repeat(listWidth));
      const detailLines = run === undefined
        ? ['No runs.']
        : wrapLines(formatRuntimeInspection(run), detailWidth);
      const maxDetail = Math.max(0, detailLines.length - rows);
      if (currentKey === selectedKey) detailScroll = Math.min(detailScroll, maxDetail);
      const scroll = currentKey === selectedKey ? detailScroll : 0;
      const visibleDetails = detailLines.slice(scroll, scroll + rows);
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
      let count = 0;
      for (const row of entries) if (row.kind === 'member') count += 1;
      const titleText = narrow ? `${title} ${count} ${focus}` : `${bold(theme as UiTheme ?? {}, title)}  ${count} runs  focus=${focus}${query.length === 0 ? '' : `  filter=${query}`}`;
      const header = truncate(titleText, width);
      let hints = `↑/↓ select/scroll · Tab pane · PgUp/PgDn details · o sort (${sort}) · / filter · c cancel · s steer · q close · live`;
      if (searching) hints = `Filter: ${query}_  Enter apply · Esc clear`;
      if (pending !== undefined) {
        const { ref } = pending.intent;
        const target = `${ref.runId.slice(0, 12)}/${ref.attemptId.slice(0, 16)}`;
        hints = pending.rejection !== undefined
          ? `${pending.kind}: rejected · ${pending.rejection} · Esc dismiss`
          : pending.kind === 'cancel'
            ? `Cancel ${target}?  y confirm · n/Esc cancel`
            : `Steer ${target}: ${pending.input}_  Enter send · Esc cancel`;
      }
      const status = actionMessage === '' ? '─'.repeat(Math.max(1, width)) : muted(theme as UiTheme ?? {}, actionMessage);
      const lines = [header, status, ...paneLines, truncate(muted(theme as UiTheme ?? {}, hints), width)];
      return lines.map((line) => (displayWidth(line) > width ? truncate(line, width) : line));
    };
    return {
      render: renderPane,
      invalidate: () => {},
      handleInput: (data) => {
        if (closed) return;
        const escape = data === '\x1b' || data === 'escape';
        const enter = data === '\r' || data === '\n';
        if (searching) {
          if (escape) { searching = false; query = ''; return; }
          if (enter) { searching = false; return; }
          if (data === '\x7f') query = query.slice(0, -1);
          else if (!data.startsWith('\x1b') && data >= ' ') query += data;
          return;
        }
        if (pending !== undefined) {
          if (escape) { pending = undefined; return; }
          if (pending.kind === 'cancel') {
            if (data === 'y' || data === 'Y') void submit(pending);
            else if (data === 'n' || data === 'N') pending = undefined;
          } else if (enter) void submit(pending);
          else if (data === '\x7f') pending.input = pending.input.slice(0, -1);
          else if (!data.startsWith('\x1b') && data >= ' ') pending.input += data;
          return;
        }
        if (data.startsWith('\x1b\x1b')) { close('closed'); return; }
        if (data === 'q' || data === '\x03' || escape) {
          if (query.length > 0) { query = ''; return; }
          close('closed');
          return;
        }
        if (data === '\t') { focus = focus === 'runs' ? 'details' : 'runs'; return; }
        if (data === '/') { searching = true; query = ''; return; }
        if (data === 'o' || data === 'O') {
          sort = sort === 'time' ? 'agent' : sort === 'agent' ? 'state' : 'time';
          return;
        }
        const kind = data === 'c' || data === 'C' ? 'cancel' : data === 's' || data === 'S' ? 'steer' : undefined;
        if (kind !== undefined) {
          if (actionBusy) return;
          const entries = view();
          const row = entries[rowMatches(entries, selectedKey)];
          const reason = controlBlocker(kind, row);
          const scopeToken = reason === undefined ? actions.scopeToken?.() : undefined;
          const onCancel = actions.onCancel;
          const onSteer = actions.onSteer;
          if (reason !== undefined) {
            actionMessage = `${kind}: rejected · ${reason}`;
          } else if (scopeToken === undefined || (kind === 'cancel' ? onCancel : onSteer) === undefined) {
            actionMessage = `${kind}: rejected · read-only: no control authorization`;
          } else if (row?.kind === 'member' && row.run !== undefined) {
            const { runId, attemptId } = row.run;
            const intent: DashboardControlIntent = { ref: { runId, attemptId }, scopeToken, commandId: randomUUID() };
            selectedKey = attemptKey(intent.ref);
            actionMessage = '';
            if (kind === 'cancel' && onCancel !== undefined) pending = { kind, intent, send: onCancel };
            else if (kind === 'steer' && onSteer !== undefined) pending = { kind, intent, send: onSteer, input: '' };
          }
          return;
        }
        if (enter) { focus = focus === 'runs' ? 'details' : 'runs'; return; }
        const delta = data === '\x1b[A' || data === 'k' ? -1 : data === '\x1b[B' || data === 'j' ? 1
          : data === '\x1b[5~' ? -10 : data === '\x1b[6~' ? 10 : 0;
        if (delta === 0) return;
        if (focus === 'details') { detailScroll = Math.max(0, detailScroll + delta); return; }
        const entries = view();
        const exact = rowMatches(entries, selectedKey);
        let index = exact < 0 ? rowMatches(entries) : exact;
        const direction = Math.sign(delta);
        let left = Math.abs(delta);
        while (index >= 0 && index < entries.length && left > 0) {
          index += direction;
          const row = entries[index];
          if (row?.kind !== 'member' || row.run === undefined) continue;
          const key = attemptKey(row.run);
          if (key !== selectedKey) {
            selectedKey = key;
            detailScroll = 0;
          }
          left -= 1;
        }
      },
      dispose,
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '90%' } });
}
