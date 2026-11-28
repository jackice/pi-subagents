import type { AgentRun } from '../runtime/subagent-service.ts';

export function formatRuntimeInspection(run: AgentRun): string[] {
  return [
    `runId: ${run.runId}`,
    `attemptId: ${run.attemptId}`,
    `agent: ${run.agentId}`,
    `mode: ${run.mode}`,
    `state: ${run.state}`,
    `cwd: ${run.cwd}`,
    `tools: ${run.tools.join(', ')}`,
    `task: ${run.task.slice(0, 500)}`,
    `usage: ${JSON.stringify(run.usage)}`,
    `cleanup: ${run.cleanup}`,
    ...(run.lastTool === undefined ? [] : [`lastTool: ${run.lastTool}`]),
    ...(run.sessionPath === undefined ? [] : [`sessionPath: ${run.sessionPath}`]),
    ...(run.parentRunId === undefined ? [] : [`parentRunId: ${run.parentRunId}`]),
    ...(run.reusedFrom === undefined ? [] : [`reusedFrom: ${run.reusedFrom.runId}/${run.reusedFrom.attemptId}`]),
    ...(run.output === undefined ? [] : [`output: ${run.output.slice(0, 2000)}`]),
    ...(run.structured === undefined ? [] : [`structured: ${JSON.stringify(run.structured).slice(0, 2000)}`]),
    ...(run.error === undefined ? [] : [`error: ${run.error}`]),
  ];
}

export interface InspectorUi {
  custom(factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
  }, options?: { overlay?: boolean }): Promise<unknown>;
}

export async function showInspector(ui: InspectorUi, title: string, lines: readonly string[]): Promise<void> {
  await ui.custom((_tui, _theme, _keybindings, done) => ({
    render: (width) => [title, '', ...lines, '', 'Esc close'].map((line) => line.slice(0, Math.max(1, width))),
    invalidate: () => {},
    handleInput: (data) => {
      if (data === '\x1b' || data === 'escape') done('closed');
    },
  }), { overlay: true });
}
