import type { AgentRun } from '../runtime/subagent-service.ts';
import { displayWidth, singleLine, wrapLines } from './format.ts';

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

function statusIcon(state: string): string {
  if (state === 'succeeded') return '✓';
  if (state === 'failed') return '✗';
  if (state === 'cancelled') return '–';
  if (state === 'running') return '●';
  if (state === 'queued' || state === 'starting') return '○';
  return '!';
}

export function toolCardLines(result: { content?: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean }, expanded: boolean): string[] {
  const details = result.details;
  if (details !== null && typeof details === 'object' && 'runId' in details && 'state' in details) {
    const run = details as AgentRun;
    const lines = [`subagent ${run.agentId} · ${statusIcon(run.state)} ${run.state} · ${run.runId.slice(0, 8)}`];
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
    return [`subagent batch · ${runs.length} runs`, ...runs.map((run) => `${statusIcon(run.state)} ${run.agentId} · ${run.state} · ${run.runId.slice(0, 8)}`)];
  }
  const text = result.content?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n') ?? '';
  return text.split('\n').slice(0, expanded ? 20 : 2);
}

// ---------------------------------------------------------------------------
// Task 单卡片（renderShell:"self"）：call 与 result 共享 state，调用方只产生一组边框。
// H0 实测：宿主不替 self 渲染加 padding，且传入的是 outer width → 这里自行应用 outputPad。
// ---------------------------------------------------------------------------
import { ToolCard, fromPiTheme, plainTheme, type ToolStatus, type ThemeLike } from '@jackice/pi-ui';

export interface TaskCardMember {
  name?: string;
  agentId: string;
  state: string;
  verdict?: 'pass' | 'fail' | 'blocked';
  lastTool?: string;
  error?: string;
  ref?: { runId: string; attemptId: string };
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

function statusOf(state: string): ToolStatus {
  if (state === 'succeeded' || state === 'done') return 'success';
  if (state === 'failed' || state === 'error' || state === 'interrupted') return 'error';
  if (state === 'running' || state === 'starting' || state === 'cancelling') return 'running';
  if (state === 'queued') return 'pending';
  return 'unknown';
}

function memberLine(member: TaskCardMember, expanded: boolean): string {
  const label = member.name === undefined ? member.agentId : `${member.name} / ${member.agentId}`;
  const verdict = member.verdict === undefined ? '' : ` · Review ${member.verdict.toUpperCase()}`;
  const tool = member.lastTool === undefined ? '' : ` · ${singleLine(member.lastTool)}`;
  const error = member.error === undefined || !expanded ? '' : ` · ${singleLine(member.error)}`;
  return `${label} · ${member.state}${verdict}${tool}${error}`;
}

function cardLines(view: TaskCardView, status: ToolStatus, theme: ThemeLike, width: number): string[] {
  const members = view.members;
  const finished = members.filter((member) => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(member.state)).length;
  const failed = members.filter((member) => ['failed', 'interrupted'].includes(member.state)).length;
  const unknown = members.some((member) => member.state === 'unknown' || member.state === 'cancelling');
  const rows = [
    view.expanded ? view.goal : singleLine(view.goal).slice(0, 200),
    ...members.flatMap((member) => {
      const lines = [memberLine(member, view.expanded === true)];
      if (view.expanded === true && member.ref !== undefined) {
        lines.push(`  run ${member.ref.runId}`, `  attempt ${member.ref.attemptId}`);
      }
      return lines;
    }),
  ];
  if (members.length > 1) rows.push(`${finished}/${members.length} finished${failed > 0 ? ` · ${failed} failed` : ''}${unknown ? ' · state unknown' : ''}`);
  if (!view.expanded) rows.push('… Expand for details');
  const card = new ToolCard(fromPiTheme(theme), {
    title: 'Task',
    status,
    meta: [`${members.length} agent${members.length === 1 ? '' : 's'}`, view.mode],
    sections: [{ rows }],
  });
  return [...card.render(width)];
}

/** 扩展自行应用 outputPad：inner = width - 2*pad，返回行可见宽度 <= outer width。 */
function padLines(lines: readonly string[], outerWidth: number, pad: number): string[] {
  if (outerWidth <= 0) return [];
  // 极窄时退化 padding，保证可见宽度不超过 outer width（0 列已在上面返回空）。
  const effectivePad = Math.max(0, Math.min(pad, Math.floor((outerWidth - 1) / 2)));
  const prefix = ' '.repeat(effectivePad);
  const inner = Math.max(1, outerWidth - effectivePad * 2);
  const rendered = lines.flatMap((line) => {
    const visible = displayWidth(line);
    if (visible <= inner) return [line];
    return wrapLines([line], inner);
  });
  return rendered.map((line) => `${prefix}${line}`);
}

export interface TaskRenderers {
  renderShell: 'self';
  renderCall: (args: Record<string, unknown>, theme: ThemeLike, context: RenderContextLike) => { render(width: number): readonly string[]; invalidate(): void };
  renderResult: (result: { details?: unknown; isError?: boolean }, options: { expanded: boolean; isPartial: boolean }, theme: ThemeLike, context: RenderContextLike) => { render(width: number): readonly string[]; invalidate(): void };
}

function viewFromArgs(args: Record<string, unknown>): TaskCardView {
  const tasks = Array.isArray(args.tasks) ? args.tasks as Array<{ agent?: unknown; name?: unknown }> : [];
  const goal = typeof args.goal === 'string' ? args.goal : (typeof args.action === 'string' ? `task ${args.action}` : 'task');
  const mode = typeof args.mode === 'string' ? args.mode : 'foreground';
  return {
    goal,
    mode,
    members: tasks.map((task) => ({ agentId: typeof task.agent === 'string' ? task.agent : 'agent', state: 'pending', ...(typeof task.name === 'string' ? { name: task.name } : {}) })),
  };
}

function viewFromDetails(details: unknown, fallback: TaskCardView): TaskCardView {
  if (details === null || typeof details !== 'object') return fallback;
  const record = details as { items?: unknown; goal?: unknown; mode?: unknown };
  if (!Array.isArray(record.items)) return fallback;
  const members: TaskCardMember[] = record.items.map((item) => {
    const entry = item as { name?: unknown; agentId?: unknown; ref?: { runId?: unknown; attemptId?: unknown }; outcome?: { kind?: unknown; result?: { state?: unknown; verdict?: unknown; lastTool?: unknown; error?: unknown } } };
    const result = entry.outcome?.kind === 'terminal' ? entry.outcome.result : undefined;
    return {
      ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
      agentId: typeof entry.agentId === 'string' ? entry.agentId : 'agent',
      state: typeof result?.state === 'string' ? result.state : (typeof entry.outcome?.kind === 'string' ? entry.outcome.kind : 'unknown'),
      ...(result?.verdict === 'pass' || result?.verdict === 'fail' || result?.verdict === 'blocked' ? { verdict: result.verdict } : {}),
      ...(typeof result?.lastTool === 'string' ? { lastTool: result.lastTool } : {}),
      ...(typeof result?.error === 'string' ? { error: result.error } : {}),
      ...(typeof entry.ref?.runId === 'string' && typeof entry.ref?.attemptId === 'string' ? { ref: { runId: entry.ref.runId, attemptId: entry.ref.attemptId } } : {}),
    };
  });
  return {
    goal: typeof record.goal === 'string' ? record.goal : fallback.goal,
    mode: typeof record.mode === 'string' ? record.mode : fallback.mode,
    members,
  };
}

/** 创建 Task 单卡渲染器；返回结构直接用于 defineTool({renderShell:'self',...})。 */
export function createTaskCardRenderers(): TaskRenderers {
  return {
    renderShell: 'self',
    renderCall: (args, theme, context) => {
      const view = viewFromArgs(args);
      const pad = Math.max(0, context.outputPad ?? 0);
      return {
        render: (width: number) => {
          if (context.state.hasResult === true) return [];
          const status: ToolStatus = context.argsComplete === true ? 'running' : 'pending';
          const lines = context.argsComplete === true ? cardLines(view, status, theme ?? plainTheme(), Math.max(1, width - pad * 2)) : ['Preparing…'];
          return padLines(lines, width, pad);
        },
        invalidate: () => {},
      };
    },
    renderResult: (result, options, theme, context) => {
      context.state.hasResult = true;
      const view = viewFromDetails(result.details, viewFromArgs({}));
      const pad = Math.max(0, context.outputPad ?? 0);
      const states = view.members.map((member) => member.state);
      const failed = states.some((state) => ['failed', 'interrupted', 'error'].includes(state));
      const unknown = states.some((state) => ['unknown', 'admitted', 'unavailable', 'wait_cancelled', 'cancelling'].includes(state));
      // 错误结果且没有成员（例如身份/准入被拒）不能显示成功。
      const status: ToolStatus = (result.isError === true && states.length === 0) ? 'error' : failed ? 'error' : unknown ? 'unknown' : 'success';
      return {
        render: (width: number) => {
          const inner = Math.max(1, width - pad * 2);
          return padLines(cardLines({ ...view, expanded: options.expanded }, status, theme ?? plainTheme(), inner), width, pad);
        },
        invalidate: () => {},
      };
    },
  };
}
