import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EventJournal } from '../runtime/event-journal.ts';
import { LaunchStore } from '../runtime/launch.ts';
import { assertLaunchDir, discoverLaunchDirs, readDoctorReport } from './doctor-command.ts';
import type { LaunchDoctorReport } from '../runtime/doctor.ts';

export const INSPECT_USAGE = 'Usage: /subagents inspect [<runId>] [--launch <launchDir>] [--events <1-50>]';

export type ParsedInspectArgs =
  | { kind: 'help' }
  | { kind: 'inspect'; runId?: string; launchDir?: string; events: number };

export class InspectCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'InspectCommandError';
    this.code = code;
  }
}

export function parseInspectArgs(raw: string): ParsedInspectArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return { kind: 'inspect', events: 10 };
  if (tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  let runId: string | undefined;
  let launchDir: string | undefined;
  let events = 10;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--launch') {
      const value = tokens[index + 1];
      if (value === undefined || value.startsWith('--')) throw new InspectCommandError('--launch requires a directory', 'USAGE');
      launchDir = value;
      index += 1;
    } else if (token === '--events') {
      const value = tokens[index + 1];
      if (value === undefined || !/^\d+$/.test(value)) throw new InspectCommandError('--events requires an integer', 'USAGE');
      events = Number(value);
      if (!Number.isSafeInteger(events) || events < 1 || events > 50) throw new InspectCommandError('--events must be 1..50', 'USAGE');
      index += 1;
    } else if (token !== undefined && !token.startsWith('--') && runId === undefined) {
      runId = token;
    } else {
      throw new InspectCommandError(`unknown argument: ${String(token)}`, 'USAGE');
    }
  }
  if (runId !== undefined && launchDir !== undefined) throw new InspectCommandError('use either runId or --launch, not both', 'USAGE');
  return { kind: 'inspect', events, ...(runId === undefined ? {} : { runId }), ...(launchDir === undefined ? {} : { launchDir }) };
}

export function findLaunchByRunId(runId: string, options: { agentDir?: string } = {}): string {
  const matches: string[] = [];
  const dirs = discoverLaunchDirs({ ...(options.agentDir === undefined ? {} : { agentDir: options.agentDir }) });
  for (const launchDir of dirs) {
    try {
      if (new LaunchStore(launchDir).readIntent()?.runId === runId) matches.push(launchDir);
    } catch {
      // Corrupt launches are reported by status/doctor, not used for runId lookup.
    }
  }
  if (matches.length === 0) throw new InspectCommandError(`run not found: ${runId}`, 'RUN_NOT_FOUND');
  if (matches.length > 1) throw new InspectCommandError(`run is ambiguous: ${runId}`, 'AMBIGUOUS_RUN');
  const only = matches[0];
  if (only === undefined) throw new InspectCommandError(`run not found: ${runId}`, 'RUN_NOT_FOUND');
  return only;
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return { unreadable: file };
  }
}

function resultSummary(value: unknown): string {
  if (value === undefined) return 'none';
  if (value === null || typeof value !== 'object') return `present type=${typeof value}`;
  const record = value as Record<string, unknown>;
  const state = typeof record.state === 'string' ? record.state : undefined;
  const text = typeof record.text === 'string' ? ` textChars=${record.text.length}` : '';
  return `present${state === undefined ? '' : ` state=${state}`}${text}`;
}

function eventSummary(event: unknown): string {
  if (event === null || typeof event !== 'object') return typeof event;
  const record = event as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : 'unknown';
  if (type === 'state' && typeof record.state === 'string') return `state=${record.state}`;
  if ((type === 'tool_start' || type === 'tool_end') && typeof record.toolName === 'string') {
    return `${type} tool=${record.toolName}${record.isError === true ? ' error=true' : ''}`;
  }
  return type;
}

export interface InspectResult {
  launchDir: string;
  runId?: string;
  attemptId?: string;
  report: LaunchDoctorReport;
  lines: string[];
}

export function inspectLaunch(launchDir: string, maxEvents = 10): InspectResult {
  assertLaunchDir(launchDir);
  const store = new LaunchStore(launchDir);
  const intent = store.readIntent();
  const claim = store.readClaim();
  const cleanup = store.readCleanup();
  const report = readDoctorReport(launchDir);
  const base = path.dirname(launchDir);
  const result = readJson(path.join(base, 'result.json'));
  const identity = readJson(path.join(base, 'identity.json'));
  const events = new EventJournal(path.join(base, 'events.jsonl')).load().slice(-maxEvents);
  const lines = [
    `launch: ${launchDir}`,
    `run: ${intent?.runId ?? 'unknown'} attempt=${intent?.attemptId ?? 'unknown'}`,
    `doctor: status=${report.status} safeToRelaunch=${report.safeToRelaunch} events=${report.evidence.eventCount}`,
    `cleanup: ${cleanup === undefined ? 'none' : `${cleanup.confirmedBy} at ${cleanup.confirmedAt}`}`,
    `result: ${resultSummary(result)}`,
    `identity: ${identity === undefined ? 'none' : 'present'}`,
    `claim: ${claim === undefined ? 'none' : `pid=${claim.pid}`}`,
    `events (last ${events.length}):`,
    ...events.map((event) => `#${event.sequence} ${eventSummary(event.event)}`),
  ];
  return {
    launchDir,
    ...(intent === undefined ? {} : { runId: intent.runId, attemptId: intent.attemptId }),
    report,
    lines,
  };
}
