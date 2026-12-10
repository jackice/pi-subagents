import { StatusLine, type UiTheme } from '@jackice/pi-ui';
import type { AgentRun } from '../runtime/subagent-service.ts';
import { plainTheme, normalizeWidth, pad, singleLine, truncate } from './format.ts';
import { formatElapsed, projectAttempt, statePresentation, stateTone, type AgentProgressView, type DelegationViewModel } from './projection.ts';

/** HUD 只显示后台任务；前台已有实时卡片，不再重复。 */
export function selectHudRuns(runs: readonly AgentRun[]): AgentRun[] {
  return runs
    .filter((run) => run.mode === 'background' && statePresentation(run.state).active)
    .sort((left, right) => (left.queuedAt - right.queuedAt) || left.runId.localeCompare(right.runId));
}

interface HudEntry {
  readonly member: AgentProgressView;
  readonly goal?: string;
}

function* hudRuns(runs: readonly AgentRun[], now: number): Iterable<HudEntry> {
  for (const run of selectHudRuns(runs)) yield { member: projectAttempt(run, now) };
}

function* hudGroups(groups: readonly DelegationViewModel[]): Iterable<HudEntry> {
  for (const group of groups) {
    // 续跑可改变执行模式，是否显示由当前成员决定而不是首次准入的模式。
    let goal = group.association === 'admission' || group.association === 'ambiguous' ? group.goal
      : group.association === 'unavailable' ? 'association unavailable' : undefined;
    for (const member of group.members) {
      if (member.mode !== 'background' || !statePresentation(member.state).active) continue;
      yield { member, ...(goal === undefined ? {} : { goal }) };
      goal = undefined;
    }
  }
}

/**
 * 紧凑后台摘要：最多 1 行汇总 + 2 行运行（更多折成 `+N`）。
 * 宽度必须来自宿主 `render(width)`，不再读 stdout。
 */
export function formatHudLines(runs: readonly AgentRun[], width: number, theme: UiTheme = plainTheme(), colors?: Readonly<Record<string, 'success' | 'error' | 'accent' | 'warning' | 'muted'>>): string[] {
  return renderHud(hudRuns(runs, Date.now()), width, theme, colors);
}

function hudLine(theme: UiTheme, text: string, width: number): string {
  return (new StatusLine(theme, { title: text }).render(width)[0] ?? '').trimEnd();
}

function renderHud(entries: Iterable<HudEntry>, width: number, theme: UiTheme, colors?: Readonly<Record<string, 'success' | 'error' | 'accent' | 'warning' | 'muted'>>): string[] {
  const limit = normalizeWidth(width);
  if (limit === 0) return [];
  const counts = new Map<string, number>();
  const rows: string[] = [];
  let active = 0;
  let disconnected = 0;
  for (const { member, goal } of entries) {
    const state = statePresentation(member.state, member.availability);
    if (state.active) active++;
    else disconnected++;
    if (limit < 48) continue;
    counts.set(state.label, (counts.get(state.label) ?? 0) + 1);
    if (rows.length === 2) continue;
    const tool = member.activity === undefined ? '' : ` · ${singleLine(member.activity)}`;
    const label = goal === undefined ? '' : ` · ${singleLine(goal)}`;
    const elapsed = member.availability === 'known' ? member.elapsedMs ?? member.queueMs : undefined;
    const stateCell = theme.fg(stateTone(member.state, member.availability, colors), pad(state.label, 12));
    const row = `${pad(member.name ?? member.agentId, 14)} ${stateCell} ${formatElapsed(elapsed)}${tool}${label}`;
    rows.push(hudLine(theme, row, limit));
  }
  const total = active + disconnected;
  if (total === 0) return [];
  if (limit < 48) {
    const unknown = disconnected === 0 ? '' : ` · ${disconnected} disconnected`;
    return [hudLine(theme, `Subagents: ${active} active${unknown}`, limit)];
  }
  const summary = [...counts.entries()].map(([state, count]) => `${count} ${state}`).join(' · ');
  const extra = total > rows.length ? ` · +${total - rows.length}` : '';
  return [hudLine(theme, `Subagents: ${summary}${extra}`, limit), ...rows];
}

/** 宿主 widget 组件：每次 render 用真实列宽重算，不依赖 stdout 快照。 */
export function createHudComponent(
  runs: () => readonly AgentRun[],
  groups?: () => readonly DelegationViewModel[],
  theme: UiTheme = plainTheme(),
  colors?: Readonly<Record<string, 'success' | 'error' | 'accent' | 'warning' | 'muted'>>,
): { render(width: number): readonly string[]; invalidate(): void } {
  return {
    render: (width: number) => groups === undefined ? formatHudLines(runs(), width, theme, colors) : renderHud(hudGroups(groups()), width, theme, colors),
    invalidate: () => {},
  };
}
