import { MarkdownView, OutputBlock, StatusLine, truncate, type UiTheme } from '@jackice/pi-ui';
import type { AgentRun } from '../runtime/subagent-service.ts';
import { singleLine } from './format.ts';
import { formatElapsed, formatUsage, statePresentation } from './projection.ts';
import { formatModelSummary, modelDetailLines } from '../runtime/model-info.ts';

export interface AgentDetailOptions {
  expanded: boolean;
  member?: {
    readonly name?: string;
    readonly itemIndex?: number;
    readonly delegationId?: string;
  };
}

/**
 * Overview 的业务组合：身份、Task、Execution、Result、可折叠 Runtime details。
 * 正文由 pi-ui OutputBlock/MarkdownView 按实际宽度折行；不再手工拼 section 边框。
 */
export function agentDetailLines(theme: UiTheme, run: AgentRun, width: number, options: AgentDetailOptions): string[] {
  const limit = Math.max(1, Math.floor(width));
  const presentation = statePresentation(run.state, run.availability);
  const lines: string[] = [];
  const memberName = options.member?.name;
  const status = new StatusLine(theme, {
    title: `${memberName === undefined ? singleLine(run.agentId) : `${singleLine(memberName)} / ${singleLine(run.agentId)}`} · ${presentation.icon} ${presentation.label}`,
    meta: run.mode,
    metaTone: 'muted',
  }).render(limit);
  lines.push(...status);
  if (options.member?.itemIndex !== undefined || options.member?.delegationId !== undefined) {
    lines.push(truncateLine([
      options.member.itemIndex === undefined ? undefined : `member ${options.member.itemIndex + 1}`,
      options.member.delegationId === undefined ? undefined : `delegation ${options.member.delegationId}`,
    ].filter((part): part is string => part !== undefined).join(' · '), limit));
  }
  const started = run.startedAt;
  const end = presentation.terminal ? run.endedAt : run.availability === 'unknown' ? undefined : Date.now();
  const elapsed = started === undefined || end === undefined ? undefined : Math.max(0, end - started);
  lines.push(truncateLine([formatElapsed(elapsed), formatUsage(run.usage), run.lastTool === undefined ? undefined : `tool ${singleLine(run.lastTool)}`].filter((part): part is string => part !== undefined && part !== '—').join(' · '), limit));
  lines.push(truncateLine(`Model: ${formatModelSummary(run.modelInfo) ?? 'unknown'}`, limit));
  lines.push('');

  lines.push(section(theme, 'TASK', limit));
  lines.push(...block(theme, run.task.length === 0 ? '—' : run.task, limit));
  lines.push('');

  lines.push(section(theme, 'EXECUTION', limit));
  const usage = formatUsage(run.usage);
  lines.push(kv('Input / Output', usage === '—' ? '—' : usage, limit));
  lines.push(kv('Last tool', run.lastTool === undefined ? '—' : singleLine(run.lastTool), limit));
  lines.push(kv('Cleanup', run.cleanup, limit));
  lines.push(kv('Review', reviewLine(run), limit));
  lines.push('');

  lines.push(section(theme, 'RESULT', limit));
  if (run.error !== undefined) {
    lines.push(theme.fg('error', 'Error'));
    lines.push(...block(theme, run.error, limit));
  }
  if (run.output !== undefined && run.output.length > 0) {
    const markdown = new MarkdownView(theme, { markdown: run.output });
    lines.push(...markdown.render(limit));
  } else if (run.structured !== undefined) {
    lines.push(...block(theme, JSON.stringify(run.structured, null, 2), limit));
  } else if (run.error === undefined) {
    lines.push(theme.fg('muted', '—'));
  }
  lines.push('');

  if (options.expanded) {
    lines.push(section(theme, 'RUNTIME DETAILS', limit));
    lines.push(...modelDetailLines(run.modelInfo).map((line) => truncateLine(line, limit)));
    lines.push(kv('runId', run.runId, limit));
    lines.push(kv('attemptId', run.attemptId, limit));
    lines.push(kv('cwd', run.cwd, limit));
    lines.push(kv('tools', run.tools.length === 0 ? '—' : run.tools.join(', '), limit));
    const sessionPath = run.sessionPath ?? run.observation?.sessionPath;
    lines.push(kv('sessionPath', sessionPath === undefined ? '—' : `${sessionPath}${run.sessionPath === undefined ? ' (observing)' : ''}`, limit));
    if (run.observation?.startAnchor !== undefined) lines.push(kv('startAnchor', String(run.observation.startAnchor), limit));
    if (run.observation?.endAnchor !== undefined) lines.push(kv('endAnchor', String(run.observation.endAnchor), limit));
  } else {
    lines.push(theme.fg('muted', '▸ Runtime details   d expand'));
  }
  return lines;
}

function block(theme: UiTheme, text: string, width: number): readonly string[] {
  const output = new OutputBlock(theme, {
    rows: text.split('\n'),
    ansi: false,
    preview: { direction: 'head', maxVisualRows: 1_000_000, expanded: true },
  });
  return output.render(width);
}

function section(theme: UiTheme, label: string, width: number): string {
  return theme.fg('muted', truncateLine(label, width));
}

function kv(label: string, value: string, width: number): string {
  const prefix = `${label}: `;
  return truncateLine(`${prefix}${value}`, width);
}

function truncateLine(text: string, width: number): string {
  return truncate(singleLine(text), width);
}

function reviewLine(run: AgentRun): string {
  if (run.verdict !== undefined && run.genericSchema !== true) return run.verdict.toUpperCase();
  if (run.structured !== undefined) return 'unverified';
  return 'unverified';
}
