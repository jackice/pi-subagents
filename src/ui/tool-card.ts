import { Inset, ToolCard, fromPiTheme, plainTheme, type ToolStatus, type ThemeLike } from '@jackice/pi-ui';
import type { AttemptRef } from '../api/protocol-v2.ts';
import type { AgentRun, RunUsage } from '../runtime/subagent-service.ts';
import { sanitizeText, singleLine, wrapLines, wrapText } from './format.ts';
import { countAttemptStates, formatUsage, isMissingExecution, statePresentation, stateTone, type Availability } from './projection.ts';
import { formatModelSummary, normalizeModelInfo, type AttemptModelInfo } from '../runtime/model-info.ts';

export interface TextComponent {
  render(width: number): readonly string[];
  invalidate(): void;
}

export function createTextComponent(lines: readonly string[]): TextComponent {
  return {
    render: (width) => wrapLines(lines, Math.max(1, width)),
    invalidate: () => {},
  };
}

export function toolCardLines(result: { content?: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean }, expanded: boolean): string[] {
  const details = result.details;
  if (details !== null && typeof details === 'object' && 'runId' in details && 'state' in details) {
    const run = details as AgentRun;
    const state = statePresentation(run.state, run.availability);
    const lines = [`subagent ${run.agentId} · ${state.icon} ${state.label} · ${run.runId.slice(0, 8)}`];
    const model = formatModelSummary(run.modelInfo);
    if (model !== undefined) lines.push(`model: ${model}`);
    if (run.lastTool !== undefined) lines.push(`tool: ${singleLine(run.lastTool)}`);
    if (run.output !== undefined) {
      lines.push('output:');
      lines.push(...run.output.split('\n').slice(0, expanded ? 20 : 2));
    }
    if (run.structured !== undefined) {
      lines.push('structured:');
      lines.push(...JSON.stringify(run.structured, null, expanded ? 2 : 0).split('\n').slice(0, expanded ? 40 : 2));
    }
    if (run.error !== undefined) lines.push(`error: ${singleLine(run.error)}`);
    return lines;
  }
  if (details !== null && typeof details === 'object' && 'runs' in details && Array.isArray((details as { runs: unknown }).runs)) {
    const runs = (details as { runs: AgentRun[] }).runs;
    return [`subagent batch · ${runs.length} runs`, ...runs.map((run) => {
      const state = statePresentation(run.state, run.availability);
      return `${state.icon} ${run.agentId} · ${state.label} · ${run.runId.slice(0, 8)}`;
    })];
  }
  const text = result.content?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n') ?? '';
  return text.split('\n').slice(0, expanded ? 20 : 2);
}

// ---------------------------------------------------------------------------
// Task 单卡片（renderShell:"self"）：call 与 result 共享 state，调用方只产生一组边框。
// H0 实测：宿主不替 self 渲染加 padding，且传入的是 outer width → 这里自行应用 outputPad。
// ---------------------------------------------------------------------------

export interface TaskCardMember {
  itemIndex: number;
  name?: string;
  agentId: string;
  state: string;
  availability: Availability;
  usage?: Readonly<RunUsage>;
  modelInfo?: AttemptModelInfo;
  cleanup?: string;
  verdict?: 'pass' | 'fail' | 'blocked';
  lastTool?: string;
  error?: string;
  ref?: AttemptRef;
}

export interface TaskCardView {
  goal: string;
  mode: string;
  members: readonly TaskCardMember[];
  expanded?: boolean;
}

interface TaskRenderState {
  hasResult?: boolean;
}

interface RenderContextLike {
  state: TaskRenderState;
  argsComplete?: boolean;
  outputPad?: number;
  expanded?: boolean;
}

function memberLines(member: TaskCardMember, inner: number, expanded: boolean, theme: ThemeLike): string[] {
  const name = member.name === undefined || member.name === member.agentId ? member.agentId : `${member.name} / ${member.agentId}`;
  const { icon, label } = statePresentation(member.state, member.availability);
  const tone = stateTone(member.state, member.availability);
  const glyph = theme.fg(tone, icon);
  const stateLabel = theme.fg(tone, label);
  const verdict = member.verdict === undefined ? '' : ` · ${theme.fg(member.verdict === 'fail' ? 'error' : member.verdict === 'pass' ? 'success' : 'warning', `Review ${member.verdict.toUpperCase()}`)}`;
  if (inner < 40) return [`${glyph} ${name} ${stateLabel}${verdict}`];
  const usage = member.usage === undefined ? undefined : formatUsage(member.usage);
  const model = formatModelSummary(member.modelInfo);
  const activity = member.lastTool === undefined ? undefined : singleLine(member.lastTool);
  const lines = [`${glyph} ${name} · ${stateLabel}${verdict}`];
  const metrics = [usage, model].filter((part): part is string => part !== undefined && part !== '—');
  if (metrics.length > 0) lines.push(`  ${metrics.join(' · ')}`);
  if (inner >= 64 && activity !== undefined) lines.push(`  ${activity}`);
  else if (metrics.length === 0 && activity !== undefined) lines.push(`  ${activity}`);
  if (member.cleanup !== undefined && (expanded || member.usage === undefined)) lines.push(`  Cleanup: ${member.cleanup}`);
  if (member.error !== undefined) {
    const error = wrapText(`error: ${member.error}`, Math.max(1, inner - 2)).slice(0, expanded ? errorLines(inner) : 2);
    lines.push(...error.map((line) => `  ${line}`));
  }
  if (expanded && member.ref !== undefined) lines.push(`  run ${member.ref.runId}`, `  attempt ${member.ref.attemptId}`);
  return lines;
}

function errorLines(inner: number): number {
  return Math.max(2, Math.min(8, Math.floor(inner / 20)));
}

function cardLines(view: TaskCardView, status: ToolStatus, theme: ThemeLike, width: number): string[] {
  const inner = Math.max(1, width - 4);
  const allMembers = view.members;
  const goalText = wrapText(sanitizeText(view.goal), inner);
  const goal = view.expanded ? goalText : goalText.slice(0, 2);
  if (!view.expanded && goalText.length > 2) goal[goal.length - 1] = `${goal[goal.length - 1] ?? ''}…`;
  const shown = allMembers.slice(0, 4);
  const rows = [
    ...(goal.length === 0 ? ['—'] : goal),
    ...shown.flatMap((member) => memberLines(member, inner, view.expanded === true, theme)),
  ];
  if (allMembers.length > shown.length) rows.push(`  +${allMembers.length - shown.length} more`);
  const { terminalCount, successCount, failedCount, cancelledCount, unknownCount } = countAttemptStates(allMembers);
  if (allMembers.length > 1) {
    const summary = [`${terminalCount}/${allMembers.length} finished`];
    if (successCount > 0) summary.push(`${successCount} succeeded`);
    if (failedCount > 0) summary.push(`${failedCount} failed`);
    if (cancelledCount > 0) summary.push(`${cancelledCount} cancelled`);
    if (unknownCount > 0) summary.push(`${unknownCount} unknown`);
    rows.push(summary.join(' · '));
  }
  if (!view.expanded) rows.push('… Expand for details');
  const statusText: Record<ToolStatus, string> = {
    success: 'succeeded', error: 'failed', running: 'running', streaming: 'running', pending: 'queued', unknown: 'unknown',
  };
  const card = new ToolCard(fromPiTheme(theme), {
    title: 'Task',
    status,
    meta: [statusText[status], `${allMembers.length} agent${allMembers.length === 1 ? '' : 's'}`, view.mode],
    sections: [{ rows }],
  });
  return [...card.render(width)];
}

export interface TaskRenderers {
  renderShell: 'self';
  renderCall: (args: Record<string, unknown>, theme: ThemeLike, context: RenderContextLike) => { render(width: number): readonly string[]; invalidate(): void };
  renderResult: (result: { details?: unknown; isError?: boolean; content?: Array<{ type: string; text?: string }> }, options: { expanded: boolean; isPartial: boolean }, theme: ThemeLike, context: RenderContextLike) => { render(width: number): readonly string[]; invalidate(): void };
}

function viewFromArgs(args: Record<string, unknown>): TaskCardView {
  const tasks = Array.isArray(args.tasks) ? args.tasks as Array<{ agent?: unknown; name?: unknown }> : [];
  const goal = typeof args.goal === 'string' ? args.goal : (typeof args.action === 'string' ? `task ${args.action}` : 'task');
  const mode = typeof args.mode === 'string' ? args.mode : 'foreground';
  return {
    goal,
    mode,
    members: tasks.map((task, itemIndex) => ({
      itemIndex, agentId: typeof task.agent === 'string' ? task.agent : 'agent', state: 'pending', availability: 'known',
      ...(typeof task.name === 'string' ? { name: task.name } : {}),
    })),
  };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
}

function refOf(value: Record<string, unknown> | undefined): AttemptRef | undefined {
  return typeof value?.runId === 'string' && typeof value.attemptId === 'string'
    ? { runId: value.runId, attemptId: value.attemptId }
    : undefined;
}

function usageOf(value: unknown): Readonly<RunUsage> | undefined {
  const usage = objectOf(value);
  const completeness = usage?.completeness;
  if (usage === undefined || (completeness !== 'complete' && completeness !== 'partial' && completeness !== 'unknown')) return undefined;
  return {
    completeness,
    ...(typeof usage.input === 'number' ? { input: usage.input } : {}),
    ...(typeof usage.output === 'number' ? { output: usage.output } : {}),
    ...(typeof usage.modelRequests === 'number' ? { modelRequests: usage.modelRequests } : {}),
  };
}

function resultFields(result: Record<string, unknown>): Pick<TaskCardMember, 'state' | 'availability' | 'verdict' | 'cleanup' | 'lastTool' | 'error' | 'usage' | 'modelInfo'> {
  const verdict = result.verdict;
  const usage = usageOf(result.usage);
  const modelInfo = normalizeModelInfo(result.modelInfo);
  return {
    state: isMissingExecution(result.availability, result.error, result.startedAt) ? 'unavailable' : typeof result.state === 'string' ? result.state : 'unknown',
    availability: result.availability === 'unknown' || typeof result.state !== 'string' ? 'unknown' : 'known',
    ...(result.genericSchema !== true && (verdict === 'pass' || verdict === 'fail' || verdict === 'blocked') ? { verdict } : {}),
    ...(typeof result.cleanup === 'string' ? { cleanup: result.cleanup } : {}),
    ...(typeof result.lastTool === 'string' ? { lastTool: result.lastTool } : {}),
    ...(typeof result.error === 'string' ? { error: result.error } : {}),
    ...(usage === undefined ? {} : { usage }),
    ...(modelInfo === undefined ? {} : { modelInfo }),
  };
}

function viewFromDetails(details: unknown): TaskCardView | undefined {
  const record = objectOf(details);
  if (record === undefined) return undefined;
  const mode = typeof record.mode === 'string' ? record.mode : 'foreground';
  if (!Array.isArray(record.items)) {
    const ref = refOf(record);
    if (ref === undefined || typeof record.agentId !== 'string' || typeof record.state !== 'string') return undefined;
    return {
      goal: typeof record.task === 'string' ? record.task : 'task',
      mode,
      members: [{ itemIndex: 0, agentId: record.agentId, ref, ...resultFields(record) }],
    };
  }
  const members = record.items.map((item, position): TaskCardMember => {
    const entry = objectOf(item);
    const outcome = objectOf(entry?.outcome);
    const ref = refOf(objectOf(entry?.ref));
    const terminal = outcome?.kind === 'terminal' ? objectOf(outcome.result) : undefined;
    // 兼容旧卡内没有重复保存 ref 的结果；有 ref 时只接受本次 invocation 的精确结果。
    const sameAttempt = terminal !== undefined
      && ((terminal.runId === undefined && terminal.attemptId === undefined)
        || (ref !== undefined && ref.runId === terminal.runId && ref.attemptId === terminal.attemptId));
    const state = outcome?.kind === 'admitted' || outcome?.kind === 'wait_cancelled' ? outcome.kind : 'unavailable';
    const progress = objectOf(entry?.progress);
    const liveState = progress !== undefined && typeof progress.state === 'string' ? progress.state : undefined;
    const liveUsage = usageOf(progress?.usage);
    const liveModel = normalizeModelInfo(progress?.modelInfo);
    return {
      itemIndex: typeof entry?.index === 'number' ? entry.index : position,
      ...(typeof entry?.name === 'string' ? { name: entry.name } : {}),
      agentId: typeof entry?.agentId === 'string' ? entry.agentId : 'agent',
      ...(ref === undefined ? {} : { ref }),
      ...(sameAttempt
        ? resultFields(terminal)
        : liveState === undefined
          ? { state, availability: state === 'admitted' ? 'known' as const : 'unknown' as const }
          : {
              state: liveState,
              availability: progress?.availability === 'unknown' ? 'unknown' as const : 'known' as const,
              ...(liveUsage === undefined ? {} : { usage: liveUsage }),
              ...(liveModel === undefined ? {} : { modelInfo: liveModel }),
              ...(typeof progress?.lastTool === 'string' ? { lastTool: progress.lastTool } : {}),
            }),
    };
  });
  members.sort((left, right) => left.itemIndex - right.itemIndex);
  return { goal: typeof record.goal === 'string' ? record.goal : 'task', mode, members };
}

interface QueryCard {
  readonly title: string;
  readonly rows: readonly string[];
}

/** list/status/control 结果不是执行结果：用独立卡片，绝不冒充 Task 成员。 */
function queryCardOf(details: unknown): QueryCard | undefined {
  const record = objectOf(details);
  if (record === undefined) return undefined;
  if (Array.isArray(record.agents)) {
    const agents = record.agents.flatMap((value) => {
      const agent = objectOf(value);
      if (agent === undefined || typeof agent.id !== 'string') return [];
      const tools = Array.isArray(agent.tools) ? agent.tools.filter((tool): tool is string => typeof tool === 'string') : [];
      const mutating = agent.mutating === true ? ' · mutating' : '';
      return [`${agent.id}${mutating}${tools.length === 0 ? '' : ` · ${tools.join(', ')}`}`];
    });
    const rows = agents.slice(0, 12);
    if (agents.length > rows.length) rows.push(`+${agents.length - rows.length} more`);
    return { title: 'Agents', rows: [`${agents.length} agent${agents.length === 1 ? '' : 's'}`, ...rows] };
  }
  if (Array.isArray(record.runs)) {
    const runs = record.runs.flatMap((value) => {
      const run = objectOf(value);
      if (run === undefined || typeof run.runId !== 'string') return [];
      return [`${run.runId.slice(0, 8)} ${typeof run.agent === 'string' ? run.agent : 'agent'} · ${typeof run.state === 'string' ? run.state : 'unknown'}`];
    });
    const rows = runs.slice(0, 12);
    if (runs.length > rows.length) rows.push(`+${runs.length - rows.length} more`);
    return { title: 'Runs', rows: [`${runs.length} run${runs.length === 1 ? '' : 's'}`, ...rows] };
  }
  if (typeof record.state === 'string' && objectOf(record.receipt) !== undefined) {
    const receipt = objectOf(record.receipt)!;
    return {
      title: 'Control',
      rows: [
        `state: ${record.state}`,
        ...(typeof receipt.state === 'string' ? [`receipt: ${receipt.state}`] : []),
        ...(typeof receipt.commandId === 'string' ? [`command: ${receipt.commandId.slice(0, 8)}`] : []),
      ],
    };
  }
  return undefined;
}

function resultStatus(view: TaskCardView | undefined, isError: boolean, partial: boolean): ToolStatus {
  const members = view?.members;
  if (members === undefined) return isError ? 'error' : partial ? 'running' : 'unknown';
  if (members.length === 0) return 'error';
  const counts = countAttemptStates(members);
  if (counts.failedCount > 0) return 'error';
  if (partial || members.some(({ state, availability }) => statePresentation(state, availability).active)) return 'running';
  return !isError && counts.successCount === members.length ? 'success' : 'unknown';
}

/** 创建 Task 单卡渲染器；返回结构直接用于 defineTool({renderShell:'self',...})。 */
export function createTaskCardRenderers(): TaskRenderers {
  return {
    renderShell: 'self',
    renderCall: (args, theme, context) => {
      const view = viewFromArgs(args);
      const pad = context.outputPad ?? 1;
      const status: ToolStatus = context.argsComplete === true ? 'running' : 'pending';
      const card = {
        render: (width: number) => context.argsComplete === true
          ? cardLines(view, status, theme ?? plainTheme(), width)
          : ['Preparing…'],
        invalidate: () => {},
      };
      const inset = new Inset(card, pad);
      return {
        render: (width: number) => context.state.hasResult === true ? [] : inset.render(width),
        invalidate: () => inset.invalidate(),
      };
    },
    renderResult: (result, options, theme, context) => {
      context.state.hasResult = true;
      const query = queryCardOf(result.details);
      const pad = context.outputPad ?? 1;
      if (query !== undefined) {
        const card = new ToolCard(fromPiTheme(theme ?? plainTheme()), {
          title: query.title,
          status: 'success',
          sections: [{ rows: [...query.rows] }],
        });
        const inset = new Inset(card, pad);
        return { render: (width: number) => [...inset.render(width)], invalidate: () => inset.invalidate() };
      }
      const view = viewFromDetails(result.details);
      if (view === undefined && result.isError === true && Array.isArray(result.content)) {
        const message = result.content
          .map((item) => typeof item.text === 'string' ? item.text : '')
          .filter((text) => text.length > 0)
          .join(' ')
          .replace(/\s+/gu, ' ')
          .trim();
        const card = new ToolCard(fromPiTheme(theme ?? plainTheme()), {
          title: 'Task rejected',
          status: 'error',
          sections: [{ rows: [message.length === 0 ? 'invalid request' : message.slice(0, 240)] }],
        });
        const inset = new Inset(card, pad);
        return { render: (width: number) => [...inset.render(width)], invalidate: () => inset.invalidate() };
      }
      const status = resultStatus(view, result.isError === true, options.isPartial);
      const expandedView = { ...(view ?? viewFromArgs({})), expanded: options.expanded };
      const card = {
        render: (width: number) => cardLines(expandedView, status, theme ?? plainTheme(), width),
        invalidate: () => {},
      };
      const inset = new Inset(card, pad);
      return {
        render: (width: number) => inset.render(width),
        invalidate: () => inset.invalidate(),
      };
    },
  };
}
