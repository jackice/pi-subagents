import type { AgentRun } from '../runtime/subagent-service.ts';
import { singleLine } from '../ui/format.ts';

export const CANCEL_USAGE = 'Usage: /subagents cancel <runId>';
export const CONFIRM_USAGE = 'Usage: /subagents confirm <runId>';
export const RESUME_USAGE = 'Usage: /subagents resume <runId> [task]';
export const STEER_USAGE = 'Usage: /subagents steer <runId> <message>';
export const HISTORY_USAGE = 'Usage: /subagents history [limit] [offset]';

export class RunCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'RunCommandError';
    this.code = code;
  }
}

export function parseRunId(raw: string, usage: string): string {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length !== 1 || tokens[0] === undefined) throw new RunCommandError(usage, 'USAGE');
  return tokens[0];
}

export function parseSteer(raw: string): { runId: string; message: string } {
  const trimmed = raw.trim();
  const space = trimmed.indexOf(' ');
  if (space <= 0) throw new RunCommandError(STEER_USAGE, 'USAGE');
  const runId = trimmed.slice(0, space);
  const message = trimmed.slice(space + 1).trim();
  if (message.length === 0) throw new RunCommandError(STEER_USAGE, 'USAGE');
  return { runId, message };
}

export function parseHistoryArgs(raw: string): { limit: number; offset: number } {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length > 2) throw new RunCommandError(HISTORY_USAGE, 'USAGE');
  const limit = tokens[0] === undefined ? 20 : Number(tokens[0]);
  const offset = tokens[1] === undefined ? 0 : Number(tokens[1]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RunCommandError(HISTORY_USAGE, 'USAGE');
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RunCommandError(HISTORY_USAGE, 'USAGE');
  return { limit, offset };
}

export function parseResumeArgs(raw: string): { runId: string; task?: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new RunCommandError(RESUME_USAGE, 'USAGE');
  const space = trimmed.indexOf(' ');
  if (space < 0) return { runId: trimmed };
  const runId = trimmed.slice(0, space);
  const task = trimmed.slice(space + 1).trim();
  return task.length === 0 ? { runId } : { runId, task };
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

export function formatHistory(runs: readonly AgentRun[], limit = 20, offset = 0): string[] {
  const history = runs.filter((run) => TERMINAL.has(run.state)).slice(offset, offset + limit);
  if (history.length === 0) return ['No terminal runs.'];
  return history.map((run) => {
    const duration = run.endedAt === undefined ? '-' : `${Math.max(0, Math.round((run.endedAt - (run.startedAt ?? run.queuedAt)) / 1000))}s`;
    return `${run.runId.slice(0, 8)}  ${run.agentId.padEnd(16).slice(0, 16)} ${run.state.padEnd(11)} ${duration.padStart(5)}  ${run.output === undefined ? '' : singleLine(run.output).slice(0, 80)}`.trimEnd();
  });
}
