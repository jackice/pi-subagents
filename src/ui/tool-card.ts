import type { AgentRun } from '../runtime/subagent-service.ts';

export interface TextComponent {
  render(width: number): readonly string[];
  invalidate(): void;
}

export function createTextComponent(lines: readonly string[]): TextComponent {
  return {
    render: (width) => lines.map((line) => line.slice(0, Math.max(1, width))),
    invalidate: () => {},
  };
}

export function toolCardLines(result: { content?: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean }, expanded: boolean): string[] {
  const details = result.details;
  if (details !== null && typeof details === 'object' && 'runId' in details && 'state' in details) {
    const run = details as AgentRun;
    const lines = [`subagent ${run.agentId} · ${run.state} · ${run.runId.slice(0, 8)}`];
    if (run.lastTool !== undefined) lines.push(`tool: ${run.lastTool}`);
    if (run.output !== undefined) lines.push(...run.output.split('\n').slice(0, expanded ? 20 : 2));
    if (run.structured !== undefined) lines.push(JSON.stringify(run.structured).slice(0, expanded ? 2000 : 200));
    if (run.error !== undefined) lines.push(`error: ${run.error}`);
    return lines;
  }
  if (details !== null && typeof details === 'object' && 'runs' in details && Array.isArray((details as { runs: unknown }).runs)) {
    const runs = (details as { runs: AgentRun[] }).runs;
    return [`subagent batch · ${runs.length} runs`, ...runs.map((run) => `${run.agentId} · ${run.state} · ${run.runId.slice(0, 8)}`)];
  }
  const text = result.content?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n') ?? '';
  return text.split('\n').slice(0, expanded ? 20 : 2);
}
