import path from 'node:path';
import { discoverLaunchDirs, readDoctorReport } from './doctor-command.ts';
import { LaunchStore } from '../runtime/launch.ts';
import type { DoctorStatus } from '../runtime/doctor.ts';

export const STATUS_USAGE = 'Usage: /subagents status';

export type ParsedStatusArgs = { kind: 'help' } | { kind: 'status' };

export class StatusCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'StatusCommandError';
    this.code = code;
  }
}

export interface RunStatus {
  launchDir: string;
  runId?: string;
  attemptId?: string;
  status: DoctorStatus | 'corrupt';
  eventCount: number;
  createdAt?: number;
  error?: string;
}

export function parseStatusArgs(raw: string): ParsedStatusArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return { kind: 'status' };
  if (tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  throw new StatusCommandError(`unknown argument: ${String(tokens[0])}`, 'USAGE');
}

export function collectRunStatuses(options: { agentDir?: string; maxRuns?: number } = {}): RunStatus[] {
  const dirs = discoverLaunchDirs({
    ...(options.agentDir === undefined ? {} : { agentDir: options.agentDir }),
    maxDirs: options.maxRuns ?? 64,
  });
  const statuses: RunStatus[] = [];
  for (const launchDir of dirs) {
    try {
      const intent = new LaunchStore(launchDir).readIntent();
      const report = readDoctorReport(launchDir);
      statuses.push({
        launchDir,
        ...(intent === undefined ? {} : { runId: intent.runId, attemptId: intent.attemptId, createdAt: intent.createdAt }),
        status: report.status,
        eventCount: report.evidence.eventCount,
      });
    } catch (error) {
      statuses.push({ launchDir, status: 'corrupt', eventCount: 0, error: String(error) });
    }
  }
  statuses.sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
  return statuses.slice(0, options.maxRuns ?? 64);
}

export function formatRunStatus(status: RunStatus): string {
  const run = status.runId ?? path.basename(path.dirname(status.launchDir));
  return `${run} status=${status.status} events=${status.eventCount}${status.error === undefined ? '' : ` error=${status.error}`}`;
}
