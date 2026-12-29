import { MarkdownView, OutputBlock, plainTheme, truncate, type Renderable, type UiTheme } from '@jackice/pi-ui';
import type { AgentDefinition } from '../definitions/agents.ts';
import type { DashboardSort } from '../definitions/ui-settings.ts';
import type { HistoryRow } from '../integration/history-snapshot.ts';
import type { TranscriptEntry } from '../observation/attempt-transcript.ts';
import { subagentsHelpLines } from '../integration/command-router.ts';
import type { AgentRun } from '../runtime/subagent-service.ts';
import { formatModelSummary } from '../runtime/model-info.ts';
import type { HubPage } from './hub.ts';
import { renderTranscriptTool } from './transcript-tool-view.ts';
import { sanitizeText, singleLine } from './format.ts';
import { formatElapsed, statePresentation, stateTone, type AgentProgressView, type DelegationViewModel, type StateTone } from './projection.ts';

export function renderTranscript(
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

export interface TranscriptAnchor {
  key: string;
  offset: number;
}

export function anchorAt(anchors: ReadonlyMap<string, number>, offset: number): TranscriptAnchor | undefined {
  let best: { key: string; row: number } | undefined;
  for (const [key, row] of anchors) {
    if (row <= offset && (best === undefined || row > best.row)) best = { key, row };
  }
  return best === undefined ? undefined : { key: best.key, offset: Math.max(0, offset - best.row) };
}

export function anchorOffset(anchors: ReadonlyMap<string, number>, anchor: TranscriptAnchor): number | undefined {
  const exact = anchors.get(anchor.key);
  if (exact !== undefined) return exact + anchor.offset;
  const rows = [...anchors.values()].sort((left, right) => left - right);
  const nearest = rows.find((row) => row >= anchor.offset) ?? rows.at(-1);
  return nearest;
}

export function leftRatio(width: number): number {
  const available = Math.max(1, width - 1);
  const factor = width < 100 ? 0.5 : 0.38;
  const left = Math.min(64, Math.max(20, Math.round(available * factor)));
  return 1 - left / available;
}

export function paneHeader(theme: UiTheme, label: string, width: number, active: boolean): string {
  return theme.bold(theme.fg(active ? 'accent' : 'muted', `${label}${active ? ' (focused)' : ''}`));
}

export function navLine(theme: UiTheme, width: number, active: HubPage): string {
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
export function unwrapBracketedPaste(data: string): string {
  if (!data.includes('\x1b[200~')) return data;
  return data.split('\x1b[200~').join('').split('\x1b[201~').join('');
}

export function lineBlock(lines: readonly string[], offset = 0, height = Number.POSITIVE_INFINITY): Renderable {
  const start = Math.max(0, offset);
  const visible = Number.isFinite(height) ? lines.slice(start, start + height) : lines.slice(start);
  return { render: (width: number) => visible.map((line) => truncate(line, width)) };
}

export function helpLinesFor(): string[] {
  return subagentsHelpLines();
}

export function cap(value: string): string {
  return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

export function runLabel(theme: UiTheme, run: AgentRun, colors?: Readonly<Record<string, StateTone>>): string {
  const presentation = statePresentation(run.state, run.availability);
  const elapsed = run.startedAt === undefined ? '' : ` ${Math.max(0, Math.floor(((run.endedAt ?? Date.now()) - run.startedAt) / 1000))}s`;
  return `${singleLine(sanitizeText(run.agentId))} ${theme.fg(stateTone(run.state, run.availability, colors), `${presentation.icon} ${presentation.label}`)}${elapsed}`;
}

export function memberLabel(theme: UiTheme, member: AgentProgressView, colors?: Readonly<Record<string, StateTone>>): string {
  const presentation = statePresentation(member.state, member.availability);
  const name = singleLine(sanitizeText(member.name ?? member.agentId));
  return `${member.itemIndex + 1}. ${name} ${theme.fg(stateTone(member.state, member.availability, colors), `${presentation.icon} ${presentation.label}`)}`;
}

export function projectRun(run: AgentRun): AgentProgressView {
  return {
    ref: { runId: run.runId, attemptId: run.attemptId }, itemIndex: 0, agentId: run.agentId, task: run.task,
    mode: run.mode, state: run.state, availability: run.availability ?? 'known',
    ...(run.startedAt === undefined ? {} : { elapsedMs: Math.max(0, (run.endedAt ?? Date.now()) - run.startedAt) }),
    usage: run.usage,
    ...(run.modelInfo === undefined ? {} : { modelInfo: run.modelInfo }),
  };
}

export function memberMeta(member: AgentProgressView): string {
  const elapsed = member.elapsedMs ?? member.queueMs;
  return elapsed === undefined ? '' : formatElapsed(elapsed);
}

export function shortGoal(goal: string): string {
  const first = sanitizeText(goal).split('\n').map((line) => singleLine(line)).find((line) => line.length > 0) ?? 'task';
  return truncate(first, 48);
}

export function historyDateKey(timestamp: number): string {
  const at = new Date(timestamp);
  if (!Number.isFinite(at.getTime())) return 'Unknown date';
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function historyLabel(theme: UiTheme, row: HistoryRow, colors?: Readonly<Record<string, StateTone>>): string {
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

export function compareGroups(left: DelegationViewModel, right: DelegationViewModel, sort: DashboardSort): number {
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

export function compareRuns(left: AgentRun, right: AgentRun, sort: DashboardSort): number {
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

export function sectionLabel(theme: UiTheme, text: string, width: number): string {
  return theme.bold(theme.fg('accent', truncate(text, width)));
}

export function wrapBlock(theme: UiTheme, text: string, width: number): readonly string[] {
  return new OutputBlock(theme, { rows: text.split('\n'), ansi: false, preview: { direction: 'head', maxVisualRows: 1_000_000, expanded: true } }).render(width);
}

export function clampLimit(value: number): number {
  if (!Number.isSafeInteger(value)) return 20;
  return Math.min(500, Math.max(1, value));
}

