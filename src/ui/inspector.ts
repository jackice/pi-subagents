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
  custom(factory: (tui: { requestRender(force?: boolean): void }, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    dispose?(): void;
  }, options?: { overlay?: boolean }): Promise<unknown>;
}

export async function showInspector(
  ui: InspectorUi,
  title: string,
  lines: readonly string[] | (() => readonly string[]),
): Promise<void> {
  await ui.custom((tui, _theme, _keybindings, done) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    const close = (value: unknown) => {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      done(value);
    };
    timer = setInterval(() => {
      if (!closed) tui.requestRender();
    }, 1000);
    timer.unref?.();
    return {
      render: (width) => {
        const current = typeof lines === 'function' ? lines() : lines;
        return [title, '', ...current, '', 'Esc close · live'].map((line) => line.slice(0, Math.max(1, width)));
      },
      invalidate: () => {},
      handleInput: (data) => {
        if (data === '\x1b' || data === 'escape') close('closed');
      },
      dispose: () => {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
        closed = true;
      },
    };
  }, { overlay: true });
}
