import type { AgentRun } from '../runtime/subagent-service.ts';
import { displayWidth, normalizeWidth, pad, singleLine, truncate } from './format.ts';

const ACTIVE = new Set(['queued', 'starting', 'running', 'cancelling']);

/** HUD 只显示后台任务；前台已有实时卡片，不再重复。 */
export function selectHudRuns(runs: readonly AgentRun[]): AgentRun[] {
  return runs
    .filter((run) => run.mode === 'background' && ACTIVE.has(run.state))
    .sort((left, right) => (left.queuedAt - right.queuedAt) || left.runId.localeCompare(right.runId));
}

function elapsed(run: AgentRun, now = Date.now()): string {
  const started = run.startedAt ?? run.queuedAt;
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * 紧凑后台摘要：最多 1 行汇总 + 2 行运行（更多折成 `+N`）。
 * 宽度必须来自宿主 `render(width)`，不再读 stdout。
 */
export function formatHudLines(runs: readonly AgentRun[], width: number): string[] {
  const limit = normalizeWidth(width);
  if (limit === 0) return [];
  const active = selectHudRuns(runs);
  if (active.length === 0) return [];
  if (limit < 48) return [truncate(`Subagents: ${active.length} active`, limit)];
  const counts = new Map<string, number>();
  for (const run of active) counts.set(run.state, (counts.get(run.state) ?? 0) + 1);
  const summary = [...counts.entries()].map(([state, count]) => `${count} ${state}`).join(' · ');
  const extra = active.length > 2 ? ` · +${active.length - 2}` : '';
  const lines = [truncate(`Subagents: ${summary}${extra}`, limit)];
  for (const run of active.slice(0, 2)) {
    const tool = run.lastTool === undefined ? '' : ` · ${singleLine(run.lastTool)}`;
    const row = `${pad(run.agentId, 14)} ${pad(run.state, 9)} ${elapsed(run)}${tool}`;
    lines.push(truncate(row.trimEnd(), limit));
  }
  return lines.map((line) => (displayWidth(line) > limit ? truncate(line, limit) : line));
}

/** 宿主 widget 组件：每次 render 用真实列宽重算，不依赖 stdout 快照。 */
export function createHudComponent(runs: () => readonly AgentRun[]): { render(width: number): readonly string[]; invalidate(): void } {
  return {
    render: (width: number) => formatHudLines(runs(), width),
    invalidate: () => {},
  };
}
