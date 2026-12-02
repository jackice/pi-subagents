import type { AgentRun } from '../runtime/subagent-service.ts';
import { singleLine, wrapLines } from './format.ts';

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
