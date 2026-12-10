import { randomUUID } from 'node:crypto';
import {
  Panel,
  ScrollViewport,
  SplitPane,
  StatusLine,
  TreeList,
  MarkdownView,
  OutputBlock,
  plainTheme,
  truncate,
  type Renderable,
  type TreeNode,
  type UiTheme,
} from '@jackice/pi-ui';
import type { AgentDefinition } from '../definitions/agents.ts';
import type { DashboardSort, ThemeColor } from '../definitions/ui-settings.ts';
import type { HistoryRow, HistorySnapshot } from '../integration/history-snapshot.ts';
import { AttemptTranscriptReader, type TranscriptEntry, type TranscriptPage } from '../observation/attempt-transcript.ts';
import { TranscriptObserver } from '../observation/transcript-observer.ts';
import { subagentsHelpLines } from '../integration/command-router.ts';
import type { AgentRun } from '../runtime/subagent-service.ts';
import type { DashboardControlIntent, DashboardControlReceipt } from './control-intent.ts';
import { agentDetailLines } from './agent-detail-view.ts';
import { renderTranscriptTool } from './transcript-tool-view.ts';
import { dropLastGrapheme, sanitizeText, singleLine } from './format.ts';
import { formatElapsed, projectAttempt, statePresentation, stateTone, type AgentProgressView, type DelegationViewModel, type StateTone } from './projection.ts';
import { formatModelSummary } from '../runtime/model-info.ts';

export type HubPage = 'runs' | 'agents' | 'history';
type Page = HubPage | 'overview' | 'help' | 'report' | 'transcript';

export interface HubHost {
  runs(): readonly AgentRun[];
  groups?(runs: readonly AgentRun[]): readonly DelegationViewModel[];
  definitions(): readonly AgentDefinition[];
  definitionError?(): string | undefined;
  history(limit: number, offset: number): HistorySnapshot;
  getRun(ref: { runId: string; attemptId: string }): AgentRun | undefined;
  refresh?(): void;
  isCurrent?(): boolean;
  subscribe?(listener: () => void): () => void;
  scopeToken?: () => string | undefined;
  onCancel?: (intent: DashboardControlIntent) => Promise<DashboardControlReceipt>;
  onSteer?: (intent: DashboardControlIntent, message: string) => Promise<DashboardControlReceipt>;
  settings: { sort: DashboardSort; colors: Readonly<Record<string, ThemeColor>> };
  taskToolActive?: boolean;
  transcript?(ref: { runId: string; attemptId: string }): { reader: AttemptTranscriptReader; subscribe?: (listener: () => void) => () => void; revision?: string } | undefined;
  dispose?(): void;
}

export interface HubOptions {
  page?: HubPage;
  /** Help 直接打开；Esc 回到主页面。 */
  help?: boolean;
  /** 精确 attempt 深链接；Esc 回到 Runs。 */
  overview?: { runId: string; attemptId: string };
  /** 诊断/报告页：同壳、只读、可滚动。 */
  report?: { title: string; lines: readonly string[] };
  limit?: number;
  offset?: number;
}

export interface HubTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

export interface HubUi {
  custom(
    factory: (tui: HubTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => HubComponent,
    options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } },
  ): Promise<unknown>;
}

export interface HubComponent {
  render(width: number): readonly string[];
  invalidate(): void;
  handleInput?(data: string): void;
  dispose?(): void;
}

type Focus = 'list' | 'detail';

interface PendingControl {
  kind: 'cancel' | 'steer';
  intent: DashboardControlIntent;
  input: string;
  rejection?: string;
}

interface SelectedMember {
  key: string;
  run: AgentRun | undefined;
  view?: AgentProgressView;
}

const SORT_ORDER: readonly DashboardSort[] = ['time', 'agent', 'state'];
const MEMBER_PREFIX = 'm:';
const GROUP_PREFIX = 'g:';
const AGENT_PREFIX = 'a:';
const HISTORY_PREFIX = 'h:';

export async function showHub(ui: HubUi, host: HubHost, options: HubOptions = {}): Promise<void> {
  await ui.custom((tui, rawTheme, _keybindings, done) => {
    const theme = typeof (rawTheme as UiTheme | undefined)?.fg === 'function' ? rawTheme as UiTheme : plainTheme();
    let page: Page = options.report !== undefined ? 'report' : options.overview !== undefined ? 'overview' : options.help === true ? 'help' : options.page ?? 'runs';
    let returnPage: Page = page === 'overview' || page === 'help' || page === 'report' ? 'runs' : page;
    let focus: Focus = 'list';
    let filter = '';
    let searching = false;
    let closed = false;
    let scroll = 0;
    let sort = host.settings.sort;
    let runsSelected: string | undefined;
    let agentSelected: string | undefined;
    let historySelected: string | undefined;
    let historyLimit = clampLimit(options.limit ?? 20);
    let historyOffset = Math.max(0, options.offset ?? 0);
    let historySnapshot: HistorySnapshot = host.history(historyLimit, historyOffset);
    let definitions: readonly AgentDefinition[] = host.definitions();
    let definitionError = host.definitionError?.();
    let actionMessage = '';
    let pending: PendingControl | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let transcriptPage: TranscriptPage | undefined;
    let transcriptObserver: TranscriptObserver | undefined;
    let transcriptReader: AttemptTranscriptReader | undefined;
    let transcriptError = '';
    let transcriptFollow = true;
    let transcriptExpand = false;
    let transcriptExpandedTools: ReadonlySet<string> = new Set();
    let transcriptFocusedTool: string | undefined;
    let transcriptScroll = 0;
    let lastBodyHeight = 1;
    let transcriptSearch = '';
    let transcriptSearching = false;
    let transcriptSearchJump = false;
    let transcriptMatchIndex = 0;
    let transcriptAnchor: TranscriptAnchor | undefined;
    let transcriptAnchorDirty = false;
    let transcriptRenderWidth = 0;
    const transcriptPositions = new Map<string, TranscriptAnchor>();
    let transcriptBack: Page = 'runs';
    let transcriptModelInfo: AgentRun['modelInfo'];
    let transcriptRef: { runId: string; attemptId: string } | undefined;
    let transcriptRevision: string | undefined;
    let transcriptGeneration = 0;
    let transcriptOlderPending = false;
    let transcriptHasSubscription = false;
    let detailsExpanded = false;
    const unsubscribe = host.subscribe?.(() => {
      if (closed || (page === 'transcript' && transcriptHasSubscription) || refreshTimer !== undefined) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (!closed) {
          invalidateSnapshot();
          if (page === 'agents') definitions = host.definitions();
          else if (page === 'history') historySnapshot = host.history(historyLimit, historyOffset);
          else if (page === 'transcript') refreshTranscript();
          tui.requestRender();
        }
      }, 100);
      refreshTimer.unref?.();
    });

    const close = () => {
      if (closed) return;
      closed = true;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      refreshTimer = undefined;
      unsubscribe?.();
      done('closed');
    };
    const invalidate = () => {
      tui.requestRender();
    };
    const refreshData = () => {
      host.refresh?.();
      invalidateSnapshot();
      definitions = host.definitions();
      definitionError = host.definitionError?.();
      historySnapshot = host.history(historyLimit, historyOffset);
      invalidate();
    };
    const selectedId = (): string => {
      if (page === 'agents') return agentSelected ?? '';
      if (page === 'history') return historySelected ?? '';
      return runsSelected ?? '';
    };
    const setSelected = (id: string): void => {
      if (page === 'agents') agentSelected = id;
      else if (page === 'history') historySelected = id;
      else runsSelected = id;
      scroll = 0;
    };

    let runsCache: readonly AgentRun[] | undefined;
    let groupCache: readonly DelegationViewModel[] | undefined;
    const invalidateSnapshot = (): void => {
      runsCache = undefined;
      groupCache = undefined;
    };
    const runs = (): readonly AgentRun[] => {
      runsCache ??= host.runs();
      return runsCache;
    };
    const groups = (): readonly DelegationViewModel[] | undefined => {
      if (host.groups === undefined) return undefined;
      groupCache ??= host.groups(runs());
      return groupCache;
    };

    const matchesFilter = (text: string): boolean => filter.length === 0 || sanitizeText(text).toLowerCase().includes(filter.toLowerCase());
    const modelText = (info: AgentRun['modelInfo']): string => formatModelSummary(info) ?? '';

    const runsTree = (): { nodes: TreeNode[]; ids: string[]; members: Map<string, SelectedMember> } => {
      const data = runs();
      const members = new Map<string, SelectedMember>();
      const grouped = groups();
      const nodes: TreeNode[] = [];
      const ids: string[] = [];
      if (grouped === undefined) {
        const ordered = [...data].sort((left, right) => compareRuns(left, right, sort));
        for (const run of ordered) {
          if (!matchesFilter(`${run.agentId} ${run.state} ${run.task} ${modelText(run.modelInfo)}`)) continue;
          const id = `${MEMBER_PREFIX}${run.runId}/${run.attemptId}`;
          members.set(id, { key: id, run });
          ids.push(id);
          const meta = memberMeta(projectRun(run));
          nodes.push({ id, label: runLabel(theme, run, host.settings.colors), ...(meta.length === 0 ? {} : { meta }) });
        }
        return { nodes, ids, members };
      }
      for (const group of [...grouped].sort((left, right) => compareGroups(left, right, sort))) {
        const groupMatches = matchesFilter(`${group.goal} ${group.mode}`);
        const children: TreeNode[] = [];
        for (const member of group.members) {
          if (!groupMatches && !matchesFilter(`${member.agentId} ${member.name ?? ''} ${member.task} ${member.state} ${modelText(member.modelInfo)}`)) continue;
          const ref = member.ref;
          const run = ref === undefined ? undefined : host.getRun(ref);
          const id = ref === undefined ? `${MEMBER_PREFIX}missing:${group.key}:${member.itemIndex}` : `${MEMBER_PREFIX}${ref.runId}/${ref.attemptId}`;
          const view = run === undefined ? member : projectAttempt(run, Date.now(), {
            index: member.itemIndex,
            ...(member.name === undefined ? {} : { name: member.name }),
            agentId: member.agentId,
            task: member.task,
          });
          members.set(id, { key: id, run, view });
          if (run !== undefined) ids.push(id);
          const meta = memberMeta(view);
          children.push({ id, label: memberLabel(theme, view, host.settings.colors), ...(meta.length === 0 ? {} : { meta }), ...(run === undefined ? { selectable: false } : {}) });
        }
        if (children.length === 0) continue;
        nodes.push({ id: `${GROUP_PREFIX}${group.key}`, label: shortGoal(group.goal), meta: `${group.terminalCount}/${group.members.length}`, selectable: false, children });
      }
      return { nodes, ids, members };
    };

    const agentsTree = (): { nodes: TreeNode[]; ids: string[] } => {
      const nodes: TreeNode[] = [];
      const ids: string[] = [];
      for (const definition of definitions) {
        if (!matchesFilter(`${definition.id} ${definition.description}`)) continue;
        const id = `${AGENT_PREFIX}${definition.id}`;
        ids.push(id);
        nodes.push({ id, label: definition.id });
      }
      return { nodes, ids };
    };

    const historyTree = (): { nodes: TreeNode[]; ids: string[]; rows: Map<string, HistoryRow> } => {
      const nodes: TreeNode[] = [];
      const ids: string[] = [];
      const rows = new Map<string, HistoryRow>();
      if (historySnapshot.kind === 'ok') {
        let dateChildren: TreeNode[] = [];
        let dateKey: string | undefined;
        for (const row of historySnapshot.rows) {
          if (!matchesFilter(`${row.runId} ${row.attemptId} ${row.agentId} ${row.state} ${row.task}`)) continue;
          const nextKey = historyDateKey(row.timestamp);
          if (nextKey !== dateKey) {
            dateChildren = [];
            dateKey = nextKey;
            nodes.push({ id: `d:${nextKey}`, label: nextKey, selectable: false, children: dateChildren });
          }
          const id = `${HISTORY_PREFIX}${row.runId}/${row.attemptId}`;
          ids.push(id);
          rows.set(id, row);
          dateChildren.push({ id, label: historyLabel(theme, row, host.settings.colors) });
        }
      }
      return { nodes, ids, rows };
    };

    const selectedRun = (): AgentRun | undefined => {
      if (page === 'history') {
        const id = historySelected;
        if (id === undefined) return undefined;
        const row = historySnapshot.kind === 'ok' ? historySnapshot.rows.find((entry) => `${HISTORY_PREFIX}${entry.runId}/${entry.attemptId}` === id) : undefined;
        return row?.run;
      }
      if (page === 'agents') return undefined;
      const member = runsTree().members.get(runsSelected ?? '');
      return member?.run;
    };

    const contextFromView = (view: AgentProgressView | undefined): { name?: string; itemIndex?: number; delegationId?: string } | undefined => {
      if (view === undefined) return undefined;
      const group = groups()?.find((entry) => entry.members.some((member) => member.ref?.runId === view.ref?.runId && member.ref?.attemptId === view.ref?.attemptId));
      return {
        ...(view.name === undefined ? {} : { name: view.name }),
        itemIndex: view.itemIndex,
        ...(group === undefined ? {} : { delegationId: group.key }),
      };
    };

    const detailLines = (width: number, preview = false): string[] => {
      if (page === 'agents') {
        const id = agentSelected?.slice(AGENT_PREFIX.length);
        const definition = definitions.find((entry) => entry.id === id);
        return definition === undefined ? ['No agent selected.'] : formatDefinition(definition, theme, width);
      }
      if (page === 'history') {
        const run = selectedRun();
        return run === undefined ? ['No history selected.'] : agentDetailLines(theme, run, Math.max(1, width), { expanded: detailsExpanded, colors: host.settings.colors, ...(preview ? { preview: { taskRows: 3, resultRows: 6 } } : {}) });
      }
      const member = runsTree().members.get(runsSelected ?? '');
      const run = member?.run;
      if (run === undefined) return ['No runs.'];
      const context = contextFromView(member?.view);
      return agentDetailLines(theme, run, Math.max(1, width), { expanded: detailsExpanded, colors: host.settings.colors, ...(preview ? { preview: { taskRows: 3, resultRows: 6 } } : {}), ...(context === undefined ? {} : { member: context }) });
    };

    const summary = (): string => {
      if (page === 'history') {
        if (historySnapshot.kind === 'forbidden') return 'Session unavailable';
        if (historySnapshot.kind === 'usage') return 'invalid page';
        const base = historySnapshot.total === 0 ? 'no terminal attempts' : `${historyOffset + 1}–${historyOffset + historySnapshot.rows.length} of ${historySnapshot.total}`;
        return historySnapshot.corrupt === 0 ? base : `${base} · ${historySnapshot.corrupt} unavailable`;
      }
      if (page === 'agents') return `${definitions.length} agents${host.taskToolActive === true ? ' · task active' : ''}`;
      if (page === 'help') return 'commands';
      const data = runs();
      return `${data.length} runs`;
    };

    const hint = (width: number): string => {
      if (pending !== undefined) {
        return pending.kind === 'cancel'
          ? `Cancel ${pending.intent.ref.runId.slice(0, 12)}/${pending.intent.ref.attemptId.slice(0, 12)}?  y confirm · n/Esc dismiss`
          : `Steer ${pending.intent.ref.runId.slice(0, 12)}: ${pending.input}_  Enter send · Esc cancel`;
      }
      if (searching) return `Filter: ${filter}_  Enter apply · Esc clear`;
      if (width < 48) {
        if (page === 'help' || page === 'report') return '↑↓ Scroll · Esc Back';
        if (page === 'transcript') return '↑↓ · Enter · Esc';
        return '↑↓ Select · Enter · i · ? · Esc';
      }
      if (width < 96) {
        if (page === 'help' || page === 'report' || page === 'overview') return '↑↓ Scroll · Enter · i · Esc';
        if (page === 'transcript') return '↑↓ · Enter · Esc';
        return '↑↓ · Enter · i · / · ? · Esc';
      }
      if (width < 140) {
        if (page === 'overview' || page === 'help' || page === 'report') return '↑↓ Scroll · Enter · i back · / Search · Esc Back';
        if (page === 'runs' || page === 'history') return '↑↓ Select · Enter Transcript · i Overview · / Filter · ? Help · Esc Back';
        return '↑↓ Select · Tab Pane · Enter · i · / Filter · ? Help · Esc Back';
      }
      if (page === 'overview') return '↑↓ scroll · PgUp/PgDn · / search · Enter transcript · i back · Esc back';
      if (page === 'transcript') return '↑↓ scroll · Tab tool · Enter expand · [ older · Ctrl+O all · F follow · r refresh · Esc back';
      if (page === 'help' || page === 'report') return '↑↓ scroll · Esc back';
      if (page === 'history') return '↑↓ select · [ ] page · / filter · Enter transcript · i overview · d details · r refresh · Esc close';
      if (page === 'agents') return '↑↓ select · Enter details · i · / filter · 1/2/3 pages · Esc close';
      return `↑↓ select · Tab pane · 1/2/3 pages · / filter · o sort · Enter transcript · i overview · d details${host.scopeToken === undefined ? '' : ' · c/s control'} · ? help · Esc close`;
    };

    const buildBody = (width: number, height: number): readonly string[] => {
      lastBodyHeight = Math.max(1, height);
      if (page === 'help') {
        const viewport = new ScrollViewport({ rows: helpLines, offset: scroll, height });
        return viewport.render(width);
      }
      if (page === 'report') {
        return new ScrollViewport({ rows: (options.report?.lines ?? []).map((line) => singleLine(sanitizeText(line))), offset: scroll, height }).render(width);
      }
      if (page === 'transcript') {
        if (transcriptError.length > 0) return [transcriptError];
        if (transcriptPage === undefined) return ['Loading transcript…'];
        const notices: string[] = [];
        const run = transcriptRef === undefined ? undefined : host.getRun(transcriptRef);
        if (run !== undefined) {
          const presentation = statePresentation(run.state, run.availability);
          const member = runsTree().members.get(`${MEMBER_PREFIX}${run.runId}/${run.attemptId}`);
          const identity = member?.view?.name ?? singleLine(sanitizeText(run.agentId));
          const end = run.endedAt ?? (presentation.terminal || run.availability === 'unknown' ? undefined : Date.now());
          const elapsed = run.startedAt === undefined || end === undefined ? undefined : Math.max(0, end - run.startedAt);
          notices.push(`${identity} · ${theme.fg(stateTone(run.state, run.availability, host.settings.colors), `${presentation.icon} ${presentation.label}`)} · ${run.mode}${elapsed === undefined ? '' : ` · ${formatElapsed(elapsed)}`} · ${run.runId.slice(0, 8)}/${run.attemptId.slice(0, 8)}`);
        }
        const model = formatModelSummary(transcriptModelInfo);
        notices.push([model === undefined ? 'Model: unknown' : `Model: ${model}`, `coverage: ${transcriptPage.coverage}`, `live: ${transcriptPage.live}`, transcriptFollow ? 'Following' : 'Paused'].join(' · '));
        if (transcriptPage.coverage !== 'exact') notices.push('! no exact attempt boundary');
        if (transcriptPage.truncated) notices.push('! earlier content omitted');
        notices.push(...transcriptPage.warnings.map((warning) => `! ${singleLine(sanitizeText(warning))}`));
        const toolKeys = transcriptPage.entries.flatMap((entry) => entry.kind === 'tool' ? [entry.key] : []);
        if (transcriptFocusedTool !== undefined && !toolKeys.includes(transcriptFocusedTool)) transcriptFocusedTool = undefined;
        const rendered = renderTranscript(transcriptPage.entries, width, theme, transcriptExpand, transcriptExpandedTools, transcriptFocusedTool);
        const bodyRows = rendered.lines;
        const query = transcriptSearch.trim().toLowerCase();
        const matches = query.length === 0 ? [] : bodyRows.flatMap((row, index) => sanitizeText(row).toLowerCase().includes(query) ? [index] : []);
        if (query.length > 0) {
          if (transcriptMatchIndex >= matches.length) transcriptMatchIndex = 0;
          if (transcriptSearchJump && matches.length > 0) {
            transcriptScroll = notices.length + 1 + (matches[transcriptMatchIndex] ?? 0);
            transcriptFollow = false;
            transcriptSearchJump = false;
          }
          notices.push(`search: ${transcriptSearch} · ${matches.length === 0 ? '0/0' : `${transcriptMatchIndex + 1}/${matches.length}`}`);
        }
        const anchors = new Map([...rendered.anchors].map(([key, row]) => [key, row + notices.length] as const));
        const widthChanged = transcriptRenderWidth !== width;
        transcriptRenderWidth = width;
        if (!transcriptFollow && (transcriptAnchorDirty || widthChanged)) {
          const target = transcriptAnchor === undefined ? undefined : anchorOffset(anchors, transcriptAnchor);
          if (target !== undefined) transcriptScroll = target;
          transcriptAnchorDirty = false;
        }
        const rows = [...notices, ...bodyRows];
        const viewport = new ScrollViewport({ rows, offset: transcriptScroll, height, followEnd: transcriptFollow });
        transcriptScroll = viewport.layout().offset;
        if (!transcriptFollow) transcriptAnchor = anchorAt(anchors, transcriptScroll);
        return viewport.render(width);
      }
      if (page === 'overview') {
        if (overviewAgentId !== undefined) {
          const definition = definitions.find((entry) => entry.id === overviewAgentId);
          const lines = definition === undefined ? ['Agent definition unavailable.'] : formatDefinition(definition, theme, width);
          if (filter.length > 0) {
            const needle = filter.toLowerCase();
            const match = lines.findIndex((line) => line.toLowerCase().includes(needle));
            if (match >= 0) scroll = match;
          }
          return new ScrollViewport({ rows: lines, offset: scroll, height }).render(width);
        }
        const run = overviewRun();
        if (run === undefined) return ['Attempt unavailable.'];
        const member = runsTree().members.get(`${MEMBER_PREFIX}${run.runId}/${run.attemptId}`);
        const context = contextFromView(member?.view);
        const lines = agentDetailLines(theme, run, width, { expanded: detailsExpanded, colors: host.settings.colors, ...(context === undefined ? {} : { member: context }) });
        if (filter.length > 0) {
          const needle = filter.toLowerCase();
          const match = lines.findIndex((line) => line.toLowerCase().includes(needle));
          if (match >= 0) scroll = match;
        }
        return new ScrollViewport({ rows: lines, offset: scroll, height }).render(width);
      }
      const tree = page === 'agents' ? agentsTree() : page === 'history' ? historyTree() : runsTree();
      const visible = tree.ids;
      const first = visible[0];
      if (first !== undefined && !visible.includes(selectedId())) setSelected(first);
      const ratio = leftRatio(width);
      const split = new SplitPane({
        left: lineBlock([]),
        right: lineBlock([]),
        ratio,
        minLeftWidth: 20,
        minRightWidth: 30,
        activePane: focus === 'list' ? 'left' : 'right',
        height,
      });
      const layout = split.layout(width);
      const listWidth = layout.twoPane ? layout.leftWidth : Math.max(1, width);
      const detailWidth = layout.twoPane ? layout.rightWidth : Math.max(1, width);
      const listContentWidth = Math.max(1, listWidth - 1);
      const detailContentWidth = Math.max(1, detailWidth - 1);
      const list = new TreeList(theme, { nodes: tree.nodes, selectedId: selectedId(), selectedActive: focus === 'list', labelFirst: true, preserveLabelTone: true });
      const listRender = list.renderRows(listContentWidth);
      const listRows = listRender.lines.map((line) => `${line} `);
      const selectedRow = listRender.rows.indexOf(selectedId());
      const listRowsHeight = Math.max(1, height - 1);
      const listStart = selectedRow < 0 ? 0 : Math.max(0, selectedRow - listRowsHeight + 1);
      const detail = detailLines(detailContentWidth, layout.twoPane);
      if (!layout.twoPane) {
        const content = focus === 'detail' ? detail : listRows;
        return new ScrollViewport({ rows: content, offset: focus === 'detail' ? scroll : listStart, height }).render(width);
      }
      const listHeader = paneHeader(theme, page === 'agents' ? 'AGENTS' : page === 'history' ? 'HISTORY' : 'TASKS', listWidth, focus === 'list');
      const detailHeader = paneHeader(theme, page === 'agents' ? 'DEFINITION' : 'OVERVIEW', detailWidth, focus === 'detail');
      const leftRows = [listHeader, ...listRows.slice(listStart, listStart + listRowsHeight)];
      const rightRows = [detailHeader, ...detail.slice(scroll, scroll + listRowsHeight).map((line) => ` ${line}`)];
      const pane = new SplitPane({
        left: lineBlock(leftRows),
        right: lineBlock(rightRows),
        ratio,
        minLeftWidth: 20,
        minRightWidth: 30,
        activePane: focus === 'list' ? 'left' : 'right',
        height,
      });
      return pane.render(width);
    };

    let helpLines: readonly string[] = [];
    let overviewRef: { runId: string; attemptId: string } | undefined = options.overview;
    let overviewAgentId: string | undefined;
    let transcriptOrigin: HubPage = 'runs';
    const overviewRun = (): AgentRun | undefined => overviewRef === undefined ? undefined : host.getRun(overviewRef);

    const transcriptObserverFor = (
      binding: { reader: AttemptTranscriptReader; subscribe?: (listener: () => void) => () => void },
      generation: number,
    ): TranscriptObserver => {
      const observer = new TranscriptObserver({
        reader: binding.reader,
        ...(binding.subscribe === undefined ? {} : { subscribe: (listener: () => void) => binding.subscribe!(() => {
          if (closed || transcriptRef === undefined) return;
          const run = host.getRun(transcriptRef);
          if (run !== undefined) transcriptModelInfo = run.modelInfo;
          const next = host.transcript?.(transcriptRef);
          if (next === undefined) {
            transcriptGeneration += 1;
            transcriptObserver?.stop();
            transcriptObserver = undefined;
            transcriptPage = undefined;
            transcriptError = 'transcript authorization changed';
            tui.requestRender();
            return;
          }
          if (next.reader !== transcriptReader) {
            void refreshTranscript();
            return;
          }
          transcriptRevision = next.revision;
          listener();
        }) }),
        coalesceMs: 100,
        onPage: (next) => {
          if (closed || generation !== transcriptGeneration || transcriptObserver !== observer) return;
          transcriptPage = next;
          const run = transcriptRef === undefined ? undefined : host.getRun(transcriptRef);
          if (run !== undefined) transcriptModelInfo = run.modelInfo;
          if (transcriptFollow) transcriptScroll = Number.MAX_SAFE_INTEGER;
          else transcriptAnchorDirty = true;
          tui.requestRender();
        },
      });
      return observer;
    };

    const openTranscript = async (run: AgentRun): Promise<void> => {
      const ref = { runId: run.runId, attemptId: run.attemptId };
      const sameLoaded = page === 'transcript'
        && transcriptRef?.runId === ref.runId
        && transcriptRef?.attemptId === ref.attemptId
        && transcriptPage !== undefined;
      if (sameLoaded) return;
      const reopening = page === 'transcript';
      const binding = host.transcript?.(ref);
      if (binding === undefined) {
        actionMessage = 'transcript unavailable · i overview';
        tui.requestRender();
        return;
      }
      const origin = reopening ? transcriptBack : page;
      const generation = ++transcriptGeneration;
      transcriptObserver?.stop();
      transcriptObserver = undefined;
      transcriptReader = binding.reader;
      transcriptRevision = binding.revision;
      transcriptHasSubscription = binding.subscribe !== undefined;
      transcriptRef = ref;
      if (!reopening) transcriptBack = origin;
      transcriptOrigin = reopening ? transcriptOrigin : origin === 'overview'
        ? (overviewAgentId === undefined ? (returnPage === 'history' ? 'history' : returnPage === 'agents' ? 'agents' : 'runs') : 'agents')
        : origin === 'history' ? 'history' : origin === 'agents' ? 'agents' : 'runs';
      transcriptPage = undefined;
      transcriptModelInfo = run.modelInfo;
      transcriptError = '';
      transcriptFollow = true;
      transcriptExpandedTools = new Set();
      transcriptFocusedTool = undefined;
      transcriptOlderPending = false;
      transcriptScroll = Number.MAX_SAFE_INTEGER;
      page = 'transcript';
      scroll = 0;
      tui.requestRender();
      const observer = transcriptObserverFor(binding, generation);
      transcriptObserver = observer;
      try {
        const loaded = await observer.start();
        if (closed || generation !== transcriptGeneration || transcriptObserver !== observer || page !== 'transcript') {
          observer.stop();
          return;
        }
        transcriptPage = loaded;
        const saved = transcriptPositions.get(`${ref.runId}/${ref.attemptId}`);
        if (saved !== undefined) {
          transcriptAnchor = saved;
          transcriptAnchorDirty = true;
          transcriptFollow = false;
        }
      } catch (error) {
        if (closed || generation !== transcriptGeneration || transcriptObserver !== observer || page !== 'transcript') return;
        transcriptError = error instanceof Error ? error.message : String(error);
      }
      tui.requestRender();
    };

    /** 授权快照变化时更新同一 Reader;只有 path/native identity/start boundary 变化才重建。 */
    const refreshTranscript = (): void => {
      if (transcriptRef === undefined) return;
      const run = host.getRun(transcriptRef);
      if (run === undefined) {
        transcriptObserver?.stop();
        transcriptObserver = undefined;
        transcriptReader = undefined;
        transcriptPage = undefined;
        transcriptError = 'transcript authorization changed';
        tui.requestRender();
        return;
      }
      const next = host.transcript?.(transcriptRef);
      if (next === undefined) {
        transcriptObserver?.stop();
        transcriptObserver = undefined;
        transcriptReader = undefined;
        transcriptPage = undefined;
        transcriptError = 'transcript authorization changed';
        tui.requestRender();
        return;
      }
      transcriptModelInfo = run.modelInfo;
      const readerChanged = next.reader !== transcriptReader;
      const bindingChanged = next.revision !== transcriptRevision;
      transcriptRevision = next.revision;
      if (readerChanged) {
        const generation = ++transcriptGeneration;
        transcriptObserver?.stop();
        transcriptReader = next.reader;
        const observer = transcriptObserverFor(next, generation);
        transcriptObserver = observer;
        void observer.start().then((page) => {
          if (closed || generation !== transcriptGeneration || transcriptObserver !== observer || page === undefined) {
            observer.stop();
            return;
          }
          transcriptPage = page;
          if (transcriptFollow) transcriptScroll = Number.MAX_SAFE_INTEGER;
          tui.requestRender();
        }).catch((error) => {
          if (closed || generation !== transcriptGeneration || transcriptObserver !== observer) return;
          transcriptError = error instanceof Error ? error.message : String(error);
          tui.requestRender();
        });
      } else if (bindingChanged || !transcriptHasSubscription) {
        void transcriptObserver?.flush().then(() => {
          if (closed || page !== 'transcript') return;
          if (transcriptFollow) transcriptScroll = Number.MAX_SAFE_INTEGER;
          tui.requestRender();
        });
      }
      if (!statePresentation(run.state, run.availability).active) void transcriptObserver?.flush();
      tui.requestRender();
    };

    const render = (width: number): readonly string[] => {
      if (closed || width <= 0) return [];
      if (host.isCurrent?.() === false) {
        return ['Run unavailable: session branch changed.', 'Reopen /subagents to authorize the current branch.'];
      }
      const budget = Math.max(0, Math.floor((tui.terminal?.rows ?? 30) * 0.9));
      if (budget === 0) return [];
      const inner = Math.max(0, width - 4);
      if (helpLines.length === 0) helpLines = helpLinesFor();
      const overviewIdentity = (): string => {
        const run = overviewRun();
        if (run === undefined) return 'unavailable';
        const member = runsTree().members.get(`${MEMBER_PREFIX}${run.runId}/${run.attemptId}`);
        return member?.view?.name ?? run.agentId;
      };
      const title = page === 'overview' ? `Overview · ${overviewAgentId ?? overviewIdentity()}`
        : page === 'help' ? 'Help'
          : page === 'report' ? `${truncate(options.report?.title ?? 'Report', Math.max(8, inner - 12))}`
            : page === 'transcript' ? `Transcript · ${transcriptOrigin}`
              : cap(page);
      const bodyHeight = Math.max(0, budget - 2);
      const status = new StatusLine(theme, {
        title: title,
        meta: actionMessage.length > 0 ? actionMessage : summary(),
        metaTone: actionMessage.length > 0 ? 'warning' : 'muted',
      }).render(inner);
      const navActive: HubPage = page === 'overview'
        ? (overviewAgentId !== undefined ? 'agents' : returnPage === 'history' ? 'history' : returnPage === 'agents' ? 'agents' : 'runs')
        : page === 'transcript' ? transcriptOrigin
          : page === 'help' || page === 'report' ? (returnPage === 'overview' ? 'runs' : returnPage === 'agents' ? 'agents' : returnPage === 'history' ? 'history' : 'runs')
            : page;
      const nav = navLine(theme, inner, navActive);
      const body = buildBody(inner, Math.max(0, bodyHeight - 2));
      const panel = new Panel(theme, {
        frame: {
          header: [{ text: 'Subagents', priority: 1 }],
          headerRight: [{ text: '', priority: 0 }],
          footer: [{ text: hint(inner) }],
          footerAlign: 'left',
        },
        paddingX: 1,
        minBodyRows: bodyHeight,
        children: [lineBlock([...status, nav, ...body])],
      });
      return panel.render(width);
    };

    const move = (delta: number): void => {
      if (focus === 'detail' || page === 'overview' || page === 'help') {
        scroll = Math.max(0, scroll + delta);
        return;
      }
      const ids = page === 'agents' ? agentsTree().ids : page === 'history' ? historyTree().ids : runsTree().ids;
      if (ids.length === 0) return;
      const current = ids.indexOf(selectedId());
      const next = Math.max(0, Math.min(ids.length - 1, (current < 0 ? 0 : current) + delta));
      const target = ids[next];
      if (target !== undefined) setSelected(target);
    };

    const openOverview = (run: AgentRun, origin: Page): void => {
      returnPage = origin;
      overviewAgentId = undefined;
      overviewRef = { runId: run.runId, attemptId: run.attemptId };
      page = 'overview';
      scroll = 0;
    };

    const openAgentDefinition = (): void => {
      if (agentSelected === undefined) return;
      returnPage = 'agents';
      overviewAgentId = agentSelected.slice(AGENT_PREFIX.length);
      overviewRef = undefined;
      page = 'overview';
      scroll = 0;
    };

    const enter = (): void => {
      if (page === 'agents') {
        openAgentDefinition();
        return;
      }
      if (page === 'overview') {
        const run = overviewRun();
        if (run !== undefined) void openTranscript(run);
        return;
      }
      const run = selectedRun();
      if (run === undefined) return;
      void openTranscript(run);
    };

    const submitControl = async (control: PendingControl): Promise<void> => {
      const message = control.input.trim();
      if (control.kind === 'steer' && message.length === 0 && control.rejection === undefined) return;
      pending = undefined;
      const reason = control.rejection
        ?? (host.scopeToken?.() !== control.intent.scopeToken ? 'scope changed' : undefined);
      if (reason !== undefined) {
        actionMessage = `${control.kind}: rejected · ${reason}`;
        return;
      }
      try {
        const result = control.kind === 'cancel'
          ? await host.onCancel?.(control.intent)
          : await host.onSteer?.(control.intent, message);
        if (result === undefined) {
          actionMessage = `${control.kind}: rejected · read-only`;
          return;
        }
        actionMessage = `${control.kind}: ${result.state}${result.reason === undefined ? '' : ` · ${result.reason}`}`;
      } catch (error) {
        actionMessage = `${control.kind}: unknown · ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        invalidate();
      }
    };

    return {
      render,
      invalidate: () => {},
      handleInput: (input: string): void => {
        if (closed) return;
        const data = unwrapBracketedPaste(input);
        const escape = data === '\x1b' || data === 'escape' || /^\x1b\[27(?:;[0-9:;]*)?u$/u.test(data);
        if (page === 'transcript') {
          if (transcriptSearching) {
            if (escape) { transcriptSearching = false; transcriptSearch = ''; return; }
            if (data === '\r' || data === '\n') { transcriptSearching = false; transcriptMatchIndex = 0; transcriptSearchJump = true; return; }
            if (data === '\x7f') { transcriptSearch = transcriptSearch.slice(0, -1); transcriptMatchIndex = 0; transcriptSearchJump = true; return; }
            if (!data.startsWith('\x1b') && data >= ' ') { transcriptSearch += data; transcriptMatchIndex = 0; transcriptSearchJump = true; return; }
            return;
          }
          if (data === 't' || data === 'T') {
            const run = transcriptRef === undefined ? undefined : host.getRun(transcriptRef);
            if (run !== undefined) void openTranscript(run);
            return;
          }
          if (data === '/') { transcriptSearching = true; transcriptSearch = ''; transcriptMatchIndex = 0; return; }
          if ((data === 'n' || data === 'N') && transcriptSearch.length > 0) {
            transcriptMatchIndex += data === 'n' ? 1 : -1;
            transcriptSearchJump = true;
            return;
          }
          if (escape) {
            if (transcriptRef !== undefined && transcriptAnchor !== undefined) {
              transcriptPositions.set(`${transcriptRef.runId}/${transcriptRef.attemptId}`, transcriptAnchor);
              while (transcriptPositions.size > 20) {
                const oldest = transcriptPositions.keys().next().value;
                if (oldest === undefined) break;
                transcriptPositions.delete(oldest);
              }
            }
            transcriptGeneration += 1;
            transcriptObserver?.stop();
            transcriptObserver = undefined;
            transcriptReader = undefined;
            transcriptPage = undefined;
            transcriptError = '';
            transcriptRef = undefined;
            transcriptHasSubscription = false;
            transcriptOlderPending = false;
            page = transcriptBack;
            scroll = 0;
            return;
          }
          if (data === 'r' || data === 'R') { void transcriptObserver?.flush(); return; }
          if (data === '[') {
            const observer = transcriptObserver;
            if (observer !== undefined && transcriptPage !== undefined && !transcriptOlderPending) {
              transcriptOlderPending = true;
              void observer.loadOlder().then((next) => {
                if (closed || transcriptObserver !== observer || next === undefined) return;
                transcriptPage = next;
                transcriptAnchorDirty = true;
                transcriptFollow = false;
                tui.requestRender();
              }).finally(() => { transcriptOlderPending = false; });
            }
            return;
          }
          if (data === '\x0f') { transcriptExpand = !transcriptExpand; transcriptAnchorDirty = true; tui.requestRender(); return; }
          if (data === '\t') {
            const keys = transcriptPage?.entries.flatMap((entry) => entry.kind === 'tool' ? [entry.key] : []) ?? [];
            if (keys.length > 0) {
              const current = transcriptFocusedTool === undefined ? -1 : keys.indexOf(transcriptFocusedTool);
              transcriptFocusedTool = keys[(current + 1) % keys.length];
              tui.requestRender();
            }
            return;
          }
          if (data === '\r' || data === '\n') {
            if (transcriptFocusedTool !== undefined) {
              const next = new Set(transcriptExpandedTools);
              if (next.has(transcriptFocusedTool)) next.delete(transcriptFocusedTool);
              else next.add(transcriptFocusedTool);
              transcriptExpandedTools = next;
              transcriptAnchorDirty = true;
              tui.requestRender();
            }
            return;
          }
          if (data === 'F' || data === '\x1b[F' || data === '\x1b[4~') { transcriptFollow = true; transcriptScroll = Number.MAX_SAFE_INTEGER; return; }
          if (data === '\x1b[H' || data === '\x1b[1~') { transcriptFollow = false; transcriptScroll = 0; return; }
          const step = data === '\x1b[A' || data === 'k' ? -1 : data === '\x1b[B' || data === 'j' ? 1
            : data === '\x1b[5~' ? -lastBodyHeight : data === '\x1b[6~' ? lastBodyHeight : 0;
          if (step !== 0) { transcriptFollow = false; transcriptScroll = Math.max(0, transcriptScroll + step); }
          return;
        }
        const confirm = data === '\r' || data === '\n';
        if (searching) {
          if (escape) { searching = false; filter = ''; scroll = 0; return; }
          if (confirm) { searching = false; return; }
          if (data === '\x7f') { filter = dropLastGrapheme(filter); return; }
          if (!data.startsWith('\x1b') && data >= ' ') { filter += data; return; }
          return;
        }
        if (pending !== undefined) {
          if (escape) { pending = undefined; return; }
          if (pending.kind === 'cancel') {
            if (data === 'y' || data === 'Y') void submitControl(pending);
            else if (data === 'n' || data === 'N') pending = undefined;
            return;
          }
          if (confirm) { void submitControl(pending); return; }
          if (data === '\x7f') { pending.input = dropLastGrapheme(pending.input); return; }
          if (!data.startsWith('\x1b') && data >= ' ') { pending.input += data; return; }
          return;
        }
        if (escape) {
          if (filter.length > 0) { filter = ''; return; }
          if (page === 'overview' || page === 'help' || page === 'report') { page = returnPage; scroll = 0; return; }
          close();
          return;
        }
        if (data === 'q' || data === '\x03') { close(); return; }
        if (data === '?') { returnPage = page; page = 'help'; scroll = 0; return; }
        if (data === '1' || data === '2' || data === '3') {
          page = data === '1' ? 'runs' : data === '2' ? 'agents' : 'history';
          focus = 'list';
          return;
        }
        if (data === 'd' || data === 'D') {
          if (page === 'runs' || page === 'history' || page === 'overview') detailsExpanded = !detailsExpanded;
          return;
        }
        if (data === '\t') { focus = focus === 'list' ? 'detail' : 'list'; return; }
        if (data === '/') { searching = true; scroll = 0; return; }
        if (data === 'r' || data === 'R') { refreshData(); return; }
        if (data === 'o' || data === 'O') {
          sort = SORT_ORDER[(SORT_ORDER.indexOf(sort) + 1) % SORT_ORDER.length]!;
          return;
        }
        if (data === '[' || data === ']') {
          if (page !== 'history') return;
          historyOffset = Math.max(0, historyOffset + (data === ']' ? historyLimit : -historyLimit));
          historySnapshot = host.history(historyLimit, historyOffset);
          historySelected = undefined;
          return;
        }
        if (data === 't' || data === 'T') {
          if (page === 'runs' || page === 'history' || page === 'overview') {
            const run = page === 'overview' ? overviewRun() : selectedRun();
            if (run !== undefined) void openTranscript(run);
          }
          return;
        }
        if (data === 'i' || data === 'I') {
          if (page === 'overview') { page = returnPage; scroll = 0; return; }
          if (page === 'agents') { openAgentDefinition(); return; }
          const run = selectedRun();
          if (run !== undefined) openOverview(run, page);
          return;
        }
        if (confirm) { enter(); return; }
        if (data === 'c' || data === 'C' || data === 's' || data === 'S') {
          if (page !== 'runs' && page !== 'overview') return;
          const run = page === 'overview' ? overviewRun() : selectedRun();
          if (run === undefined) return;
          const scopeToken = host.scopeToken?.();
          const kind = data === 'c' || data === 'C' ? 'cancel' : 'steer';
          const send = kind === 'cancel' ? host.onCancel : host.onSteer;
          if (scopeToken === undefined || send === undefined) {
            actionMessage = `${kind}: rejected · read-only: no control authorization`;
            return;
          }
          const presentation = statePresentation(run.state, run.availability);
          if (!presentation.active && !(kind === 'cancel' && run.state === 'queued')) {
            actionMessage = `${kind}: rejected · attempt is ${run.state}`;
            return;
          }
          pending = { kind, intent: { ref: { runId: run.runId, attemptId: run.attemptId }, scopeToken, commandId: randomUUID() }, input: '' };
          actionMessage = '';
          return;
        }
        const delta = data === '\x1b[A' || data === 'k' ? -1 : data === '\x1b[B' || data === 'j' ? 1
          : data === '\x1b[5~' ? -lastBodyHeight : data === '\x1b[6~' ? lastBodyHeight
            : data === '\x1b[H' || data === '\x1b[1~' ? 'home' : data === '\x1b[F' || data === '\x1b[4~' ? 'end' : 0;
        if (delta === 'home') { scroll = 0; return; }
        if (delta === 'end') { scroll = Number.MAX_SAFE_INTEGER; return; }
        if (delta !== 0) move(delta);
      },
      dispose: () => {
        if (refreshTimer !== undefined) clearTimeout(refreshTimer);
        refreshTimer = undefined;
        unsubscribe?.();
        transcriptObserver?.stop();
        transcriptObserver = undefined;
        transcriptReader = undefined;
        host.dispose?.();
      },
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '100%' } });
}

function renderTranscript(
  entries: readonly TranscriptEntry[],
  width: number,
  theme: UiTheme,
  expanded: boolean,
  expandedTools: ReadonlySet<string> = new Set(),
  focusedTool?: string,
): { lines: string[]; anchors: Map<string, number> } {
  const lines: string[] = [];
  const anchors = new Map<string, number>();
  for (const entry of entries) {
    anchors.set(entry.key, lines.length);
    if (entry.kind === 'user' || entry.kind === 'assistant') {
      const markdown = new MarkdownView(theme, { markdown: entry.text });
      const rendered = markdown.render(Math.max(1, width - 2));
      lines.push(entry.kind === 'user' ? '› You' : 'Assistant');
      for (const line of rendered) lines.push(`  ${line}`);
      lines.push('');
      continue;
    }
    if (entry.kind === 'notice') {
      lines.push(truncate(`! ${singleLine(sanitizeText(entry.text))}`, width));
      continue;
    }
    if (entry.kind !== 'tool') continue;
    lines.push(...renderTranscriptTool({
      entry,
      expanded: expanded || expandedTools.has(entry.key),
      ...(focusedTool === entry.key ? { focused: true } : {}),
      theme,
      width,
    }));
    lines.push('');
  }
  return { lines, anchors };
}

interface TranscriptAnchor {
  key: string;
  offset: number;
}

function anchorAt(anchors: ReadonlyMap<string, number>, offset: number): TranscriptAnchor | undefined {
  let best: { key: string; row: number } | undefined;
  for (const [key, row] of anchors) {
    if (row <= offset && (best === undefined || row > best.row)) best = { key, row };
  }
  return best === undefined ? undefined : { key: best.key, offset: Math.max(0, offset - best.row) };
}

function anchorOffset(anchors: ReadonlyMap<string, number>, anchor: TranscriptAnchor): number | undefined {
  const exact = anchors.get(anchor.key);
  if (exact !== undefined) return exact + anchor.offset;
  const rows = [...anchors.values()].sort((left, right) => left - right);
  const nearest = rows.find((row) => row >= anchor.offset) ?? rows.at(-1);
  return nearest;
}

function leftRatio(width: number): number {
  const available = Math.max(1, width - 1);
  const factor = width < 100 ? 0.5 : 0.38;
  const left = Math.min(64, Math.max(20, Math.round(available * factor)));
  return 1 - left / available;
}

function paneHeader(theme: UiTheme, label: string, width: number, active: boolean): string {
  return theme.bold(theme.fg(active ? 'accent' : 'muted', `${label}${active ? ' (focused)' : ''}`));
}

function navLine(theme: UiTheme, width: number, active: HubPage): string {
  const parts = [
    { key: 'runs' as const, label: '1 Runs' },
    { key: 'agents' as const, label: '2 Agents' },
    { key: 'history' as const, label: '3 History' },
  ].map((item) => item.key === active
    ? theme.fg('accent', `[${item.label}]`)
    : theme.fg('muted', item.label));
  return truncate(` ${parts.join('  ')}`, width);
}

/** Ghostty/终端粘贴包裹在 bracketed paste 标记中;去壳后按普通输入处理。 */
function unwrapBracketedPaste(data: string): string {
  if (!data.includes('\x1b[200~')) return data;
  return data.split('\x1b[200~').join('').split('\x1b[201~').join('');
}

function lineBlock(lines: readonly string[], offset = 0, height = Number.POSITIVE_INFINITY): Renderable {
  const start = Math.max(0, offset);
  const visible = Number.isFinite(height) ? lines.slice(start, start + height) : lines.slice(start);
  return { render: (width: number) => visible.map((line) => truncate(line, width)) };
}

function helpLinesFor(): string[] {
  return subagentsHelpLines();
}

function cap(value: string): string {
  return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

function runLabel(theme: UiTheme, run: AgentRun, colors?: Readonly<Record<string, StateTone>>): string {
  const presentation = statePresentation(run.state, run.availability);
  const elapsed = run.startedAt === undefined ? '' : ` ${Math.max(0, Math.floor(((run.endedAt ?? Date.now()) - run.startedAt) / 1000))}s`;
  return `${singleLine(sanitizeText(run.agentId))} ${theme.fg(stateTone(run.state, run.availability, colors), `${presentation.icon} ${presentation.label}`)}${elapsed}`;
}

function memberLabel(theme: UiTheme, member: AgentProgressView, colors?: Readonly<Record<string, StateTone>>): string {
  const presentation = statePresentation(member.state, member.availability);
  const name = singleLine(sanitizeText(member.name ?? member.agentId));
  return `${member.itemIndex + 1}. ${name} ${theme.fg(stateTone(member.state, member.availability, colors), `${presentation.icon} ${presentation.label}`)}`;
}

function projectRun(run: AgentRun): AgentProgressView {
  return {
    ref: { runId: run.runId, attemptId: run.attemptId }, itemIndex: 0, agentId: run.agentId, task: run.task,
    mode: run.mode, state: run.state, availability: run.availability ?? 'known',
    ...(run.startedAt === undefined ? {} : { elapsedMs: Math.max(0, (run.endedAt ?? Date.now()) - run.startedAt) }),
    usage: run.usage,
    ...(run.modelInfo === undefined ? {} : { modelInfo: run.modelInfo }),
  };
}

function memberMeta(member: AgentProgressView): string {
  const elapsed = member.elapsedMs ?? member.queueMs;
  return elapsed === undefined ? '' : formatElapsed(elapsed);
}

function shortGoal(goal: string): string {
  const first = sanitizeText(goal).split('\n').map((line) => singleLine(line)).find((line) => line.length > 0) ?? 'task';
  return truncate(first, 48);
}

function historyDateKey(timestamp: number): string {
  const at = new Date(timestamp);
  if (!Number.isFinite(at.getTime())) return 'Unknown date';
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function historyLabel(theme: UiTheme, row: HistoryRow, colors?: Readonly<Record<string, StateTone>>): string {
  const presentation = statePresentation(row.state);
  const at = new Date(row.timestamp);
  const stamp = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const model = formatModelSummary(row.run.modelInfo);
  return `${theme.fg(stateTone(row.state, 'known', colors), `${presentation.icon} ${presentation.label}`)} ${singleLine(sanitizeText(row.agentId))} ${stamp}${model === undefined ? '' : ` · ${model}`}`;
}

const STATE_SORT_ORDER: Record<string, number> = {
  running: 0, starting: 0, cancelling: 0,
  queued: 1,
  failed: 2, interrupted: 2,
  succeeded: 3, cancelled: 3,
  unknown: 4,
};

function groupSortRank(group: DelegationViewModel): number {
  if (group.members.some((member) => statePresentation(member.state, member.availability).active && member.state !== 'queued')) return 0;
  if (group.members.some((member) => member.state === 'queued')) return 1;
  if (group.failedCount > 0) return 2;
  if (group.successCount > 0) return 3;
  if (group.cancelledCount > 0) return 4;
  return 5;
}

function compareGroups(left: DelegationViewModel, right: DelegationViewModel, sort: DashboardSort): number {
  if (sort === 'agent') {
    const leftKey = `${left.members[0]?.name ?? left.members[0]?.agentId ?? ''}`;
    const rightKey = `${right.members[0]?.name ?? right.members[0]?.agentId ?? ''}`;
    return leftKey.localeCompare(rightKey) || right.createdAt - left.createdAt || left.key.localeCompare(right.key);
  }
  if (sort === 'state') {
    return groupSortRank(left) - groupSortRank(right) || right.createdAt - left.createdAt || left.key.localeCompare(right.key);
  }
  return right.createdAt - left.createdAt || left.key.localeCompare(right.key);
}

function compareRuns(left: AgentRun, right: AgentRun, sort: DashboardSort): number {
  if (sort === 'agent') return left.agentId.localeCompare(right.agentId) || right.queuedAt - left.queuedAt;
  if (sort === 'state') {
    return (STATE_SORT_ORDER[left.state] ?? 9) - (STATE_SORT_ORDER[right.state] ?? 9) || right.queuedAt - left.queuedAt;
  }
  return right.queuedAt - left.queuedAt;
}

export function formatDefinition(definition: AgentDefinition, theme: UiTheme = plainTheme(), width = 120): string[] {
  const limit = Math.max(1, width);
  const lines: string[] = [];
  lines.push(theme.bold(singleLine(sanitizeText(definition.id))));
  lines.push('');
  lines.push(sectionLabel(theme, 'DESCRIPTION', limit));
  lines.push(...new MarkdownView(theme, { markdown: definition.description }).render(limit));
  lines.push('');
  lines.push(sectionLabel(theme, 'CONFIGURATION', limit));
  lines.push(...wrapBlock(theme, `Configured model: ${definition.model ?? 'inherit'}`, limit));
  lines.push(...wrapBlock(theme, `Thinking: ${definition.thinking ?? 'default'}`, limit));
  lines.push('');
  lines.push(sectionLabel(theme, 'TOOLS', limit));
  lines.push(...wrapBlock(theme, definition.tools.length === 0 ? '—' : definition.tools.join(', '), limit));
  lines.push('');
  lines.push(sectionLabel(theme, 'SOURCE', limit));
  lines.push(...wrapBlock(theme, singleLine(sanitizeText(definition.sourcePath)), limit));
  if (definition.skills.length > 0) lines.push(...wrapBlock(theme, `Skills: ${definition.skills.join(', ')}`, limit));
  if (definition.optionalSkills.length > 0) lines.push(...wrapBlock(theme, `Optional skills: ${definition.optionalSkills.join(', ')}`, limit));
  return lines;
}

function sectionLabel(theme: UiTheme, text: string, width: number): string {
  return theme.bold(theme.fg('accent', truncate(text, width)));
}

function wrapBlock(theme: UiTheme, text: string, width: number): readonly string[] {
  return new OutputBlock(theme, { rows: text.split('\n'), ansi: false, preview: { direction: 'head', maxVisualRows: 1_000_000, expanded: true } }).render(width);
}

function clampLimit(value: number): number {
  if (!Number.isSafeInteger(value)) return 20;
  return Math.min(500, Math.max(1, value));
}

