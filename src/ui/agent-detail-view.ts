import { MarkdownView, OutputBlock, truncate, type UiTheme } from '@jackice/pi-ui';
import type { AgentRun } from '../runtime/subagent-service.ts';
import { displayWidth, singleLine } from './format.ts';
import { formatElapsed, formatUsage, statePresentation, stateTone, type StateTone } from './projection.ts';
import { formatModelSummary, modelDetailLines } from '../runtime/model-info.ts';

export interface AgentDetailOptions {
  expanded: boolean;
  /** 右栏摘要：Task/Result 按视觉行预算预览;全宽 Overview 不传。 */
  preview?: { readonly taskRows: number; readonly resultRows: number };
  member?: {
    readonly name?: string;
    readonly itemIndex?: number;
    readonly delegationId?: string;
  };
  colors?: Readonly<Record<string, StateTone>>;
}

/**
 * Overview 的业务组合：身份/状态 → 模型 → Task → Result/Activity → Execution → Runtime details。
 * 右栏与全宽共用同一组合,仅预览预算不同；正文由公共组件按真实宽度折行。
 */
export function agentDetailLines(theme: UiTheme, run: AgentRun, width: number, options: AgentDetailOptions): string[] {
  const limit = Math.max(1, Math.floor(width));
  const presentation = statePresentation(run.state, run.availability);
  const lines: string[] = [];
  const memberName = options.member?.name === undefined ? undefined : singleLine(options.member.name);
  const agentId = singleLine(run.agentId);
  const identity = memberName === undefined || memberName.length === 0 || memberName === agentId
    ? agentId
    : `${memberName} / ${agentId}`;
  const elapsed = elapsedOf(run, presentation.terminal, presentation.terminal ? run.endedAt : run.availability === 'unknown' ? undefined : Date.now());
  lines.push(statusHeader(theme, identity, presentation, stateTone(run.state, run.availability, options.colors), [run.mode, formatElapsed(elapsed)].filter((part) => part !== '—').join(' · '), limit));
  lines.push(truncateLine(`Model: ${formatModelSummary(run.modelInfo) ?? 'unknown'}`, limit));
  lines.push('');

  lines.push(section(theme, 'TASK', limit));
  lines.push(...preview(theme, run.task.length === 0 ? '—' : run.task, limit, options.preview?.taskRows));
  lines.push('');

  const activity = !presentation.terminal && run.output === undefined && run.structured === undefined;
  lines.push(section(theme, activity ? 'ACTIVITY' : 'RESULT', limit));
  const review = reviewLine(run);
  if (review !== undefined) {
    const tone = run.verdict === 'fail' ? 'error' : run.verdict === 'pass' ? 'success' : 'warning';
    lines.push(truncateLine(`${theme.fg('muted', 'Review:')} ${theme.fg(tone, review)}`, limit));
  }
  if (run.error !== undefined) {
    lines.push(theme.fg('error', 'Error'));
    lines.push(...preview(theme, run.error, limit, options.preview?.resultRows));
  }
  if (run.output !== undefined && run.output.length > 0) {
    lines.push(...previewMarkdown(theme, run.output, limit, options.preview?.resultRows));
  } else if (run.structured !== undefined) {
    lines.push(...preview(theme, JSON.stringify(run.structured, null, 2), limit, options.preview?.resultRows));
  } else if (run.error === undefined) {
    lines.push(activity ? activityLine(theme, run, presentation.label) : theme.fg('muted', '—'));
  }
  lines.push('');

  lines.push(section(theme, 'EXECUTION', limit));
  lines.push(...executionLines(theme, run, limit, activity));
  lines.push('');

  if (options.expanded) {
    lines.push(section(theme, 'RUNTIME DETAILS', limit));
    lines.push(...modelDetailLines(run.modelInfo).flatMap((line) => detailBlock(theme, line, limit)));
    if (options.member?.itemIndex !== undefined || options.member?.delegationId !== undefined) {
      lines.push(...detailBlock(theme, [
        options.member.itemIndex === undefined ? undefined : `member ${options.member.itemIndex + 1}`,
        options.member.delegationId === undefined ? undefined : `delegation ${options.member.delegationId}`,
      ].filter((part): part is string => part !== undefined).join(' · '), limit));
    }
    lines.push(...detailBlock(theme, `runId: ${run.runId}`, limit));
    lines.push(...detailBlock(theme, `attemptId: ${run.attemptId}`, limit));
    lines.push(...detailBlock(theme, `cwd: ${run.cwd}`, limit));
    lines.push(...detailBlock(theme, `tools: ${run.tools.length === 0 ? '—' : run.tools.join(', ')}`, limit));
    const sessionPath = run.sessionPath ?? run.observation?.sessionPath;
    lines.push(...detailBlock(theme, `sessionPath: ${sessionPath === undefined ? '—' : `${sessionPath}${run.sessionPath === undefined ? ' (observing)' : ''}`}`, limit));
    if (run.observation?.startAnchor !== undefined) lines.push(...detailBlock(theme, `startAnchor: ${String(run.observation.startAnchor)}`, limit));
    if (run.observation?.endAnchor !== undefined) lines.push(...detailBlock(theme, `endAnchor: ${String(run.observation.endAnchor)}`, limit));
  } else {
    lines.push(theme.fg('muted', '▸ Runtime details · d expand'));
  }
  return lines;
}

function statusHeader(
  theme: UiTheme,
  identity: string,
  presentation: { icon: string; label: string },
  tone: string,
  meta: string,
  width: number,
): string {
  const metaText = meta.length === 0 ? '' : theme.fg('muted', meta);
  const metaWidth = displayWidth(metaText);
  const stateText = `${presentation.icon} ${presentation.label}`;
  const stateWidth = displayWidth(stateText);
  const available = Math.max(1, width - (metaWidth > 0 ? metaWidth + 1 : 0));
  const identityBudget = Math.max(1, available - stateWidth - 3);
  const identityText = truncate(identity, identityBudget);
  const left = `${identityText} · ${theme.fg(tone as never, stateText)}`;
  const gap = Math.max(0, width - displayWidth(left) - metaWidth);
  return `${left}${' '.repeat(gap)}${metaText}`;
}

function elapsedOf(run: AgentRun, terminal: boolean, end: number | undefined): number | undefined {
  return run.startedAt === undefined || end === undefined ? undefined : Math.max(0, end - run.startedAt);
}

function preview(theme: UiTheme, text: string, width: number, maxRows: number | undefined): readonly string[] {
  const rendered = block(theme, text, width);
  if (maxRows === undefined || rendered.length <= maxRows) return rendered;
  const keep = Math.max(1, maxRows - 1);
  return [...rendered.slice(0, keep), theme.fg('muted', '… · i Full overview')];
}

function previewMarkdown(theme: UiTheme, markdownText: string, width: number, maxRows: number | undefined): readonly string[] {
  const view = new MarkdownView(theme, { markdown: markdownText });
  const rendered = view.render(width);
  if (maxRows === undefined || rendered.length <= maxRows) return rendered;
  const keep = Math.max(1, maxRows - 1);
  return [...rendered.slice(0, keep), theme.fg('muted', '… · i Full overview')];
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
  return theme.bold(theme.fg('accent', truncateLine(label, width)));
}

function label(theme: UiTheme, text: string): string {
  return theme.bold(theme.fg('muted', text));
}

function executionLines(theme: UiTheme, run: AgentRun, width: number, activity: boolean): string[] {
  const usage = run.usage;
  const partial = usage?.completeness === 'partial';
  const input = number(usage?.input);
  const output = number(usage?.output);
  const total = usage?.input === undefined || usage?.output === undefined ? undefined : number(usage.input + usage.output);
  const responses = usage?.modelRequests === undefined ? undefined : `${number(usage.modelRequests)} observed`;
  const pairs: Array<[string, string]> = [
    ['Input', input ?? '—'],
    ['Output', output ?? '—'],
    ['Total', total ?? '—'],
    ['Responses', responses ?? '—'],
    ...(activity || run.lastTool === undefined ? [] : [['Last tool', run.lastTool] as [string, string]]),
    ['Cleanup', run.cleanup],
  ];
  if (partial) pairs.push(['Usage', 'partial']);
  if (width >= 56) {
    const column = Math.max(20, Math.floor((width - 2) / 2));
    const lines: string[] = [];
    for (let index = 0; index < pairs.length; index += 2) {
      const left = formatPair(theme, pairs[index]!, column);
      const right = pairs[index + 1] === undefined ? '' : formatPair(theme, pairs[index + 1]!, column);
      lines.push(right.length === 0 ? left : `${left}  ${right}`);
    }
    return lines;
  }
  return pairs.map(([key, value]) => `${label(theme, `${key}:`)} ${value}`);
}

function formatPair(theme: UiTheme, pair: readonly [string, string], width: number): string {
  const key = `${pair[0]}:`;
  const used = key.length + 1;
  return `${label(theme, key)} ${truncate(pair[1], Math.max(1, width - used))}`;
}

function activityLine(theme: UiTheme, run: AgentRun, stateLabel: string): string {
  if (run.lastTool !== undefined) return theme.fg('muted', `Last tool: ${singleLine(run.lastTool)}`);
  return theme.fg('muted', `${stateLabel} · no output observed`);
}

function detailBlock(theme: UiTheme, text: string, width: number): readonly string[] {
  return block(theme, text, width);
}

function truncateLine(text: string, width: number): string {
  return truncate(singleLine(text), Math.max(1, width));
}

function reviewLine(run: AgentRun): string | undefined {
  if (run.verdict !== undefined && run.genericSchema !== true) return run.verdict.toUpperCase();
  return 'unverified';
}

function number(value: number | undefined): string | undefined {
  return value === undefined ? undefined : new Intl.NumberFormat('en-US').format(value);
}
