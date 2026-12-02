import type { AgentRun } from '../runtime/subagent-service.ts';
import { singleLine } from './format.ts';

const ACTIVE = new Set(['queued', 'starting', 'running', 'cancelling']);

function elapsed(run: AgentRun): string {
  const started = run.startedAt ?? run.queuedAt;
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function formatHudLines(runs: readonly AgentRun[], width = process.stdout.columns ?? 120): string[] {
  const active = runs.filter((run) => ACTIVE.has(run.state));
  if (active.length === 0 || width <= 0) return [];
  if (width < 48) return [`Subagents: ${active.length} active`.slice(0, width)];
  const counts = new Map<string, number>();
  for (const run of active) counts.set(run.state, (counts.get(run.state) ?? 0) + 1);
  const summary = [...counts.entries()].map(([state, count]) => `${count} ${state}`).join(' · ');
  const lines = [`Subagents: ${summary}`];
  for (const run of active.slice(0, 5)) {
    const tool = run.lastTool === undefined ? '' : ` · ${singleLine(run.lastTool)}`;
    lines.push(`${run.agentId.padEnd(16).slice(0, 16)} ${run.state.padEnd(10)} ${elapsed(run)}${tool}`.trimEnd());
  }
  if (active.length > 5) lines.push(`… +${active.length - 5} more`);
  return lines.map((line) => line.slice(0, width));
}
