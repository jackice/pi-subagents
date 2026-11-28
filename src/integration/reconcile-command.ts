import { lstatSync, readdirSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CommandJournal, CommandJournalError, type ReconciliationDecision, type ReconciliationRecord } from '../runtime/command-journal.ts';

export const RECONCILE_USAGE = 'Usage: /subagents reconcile <commandId> [--journal <commands.jsonl>] [--decision abandon|unknown] [--reason <text>]';

export interface ReconcileRequest {
  commandId: string;
  decision: ReconciliationDecision;
  reason: string;
  journalPath?: string;
}

export type ParsedReconcileArgs = { kind: 'help' } | { kind: 'reconcile'; request: ReconcileRequest };

export class ReconcileCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'ReconcileCommandError';
    this.code = code;
  }
}

function requireValue(tokens: string[], index: number, flag: string): string {
  const value = tokens[index + 1];
  if (value === undefined || value.startsWith('--')) throw new ReconcileCommandError(`${flag} requires a value`, 'USAGE');
  return value;
}

export function parseReconcileArgs(raw: string): ParsedReconcileArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0 || tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  if (tokens[0] !== 'reconcile') throw new ReconcileCommandError('unknown subcommand; expected reconcile', 'USAGE');
  const rest = tokens.slice(1);
  const commandId = rest[0];
  if (commandId === undefined || commandId.startsWith('--')) throw new ReconcileCommandError('commandId is required', 'USAGE');
  let decision: ReconciliationDecision = 'abandon';
  let reason = 'user-confirmed-via-/subagents reconcile';
  let journalPath: string | undefined;
  for (let index = 1; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === undefined) break;
    if (flag === '--journal') {
      journalPath = requireValue(rest, index, flag);
      index += 1;
    } else if (flag === '--decision') {
      const value = requireValue(rest, index, flag);
      if (value !== 'abandon' && value !== 'unknown') throw new ReconcileCommandError('decision must be abandon or unknown', 'USAGE');
      decision = value;
      index += 1;
    } else if (flag === '--reason') {
      let valueIndex = index + 1;
      reason = requireValue(rest, index, flag);
      while (rest[valueIndex + 1] !== undefined && !rest[valueIndex + 1]?.startsWith('--')) {
        valueIndex += 1;
        const next = rest[valueIndex];
        if (next === undefined) break;
        reason = `${reason} ${next}`;
      }
      index = valueIndex;
    } else {
      throw new ReconcileCommandError(`unknown argument: ${flag}`, 'USAGE');
    }
  }
  return { kind: 'reconcile', request: { commandId, decision, reason, ...(journalPath === undefined ? {} : { journalPath }) } };
}

export interface JournalLookupOptions {
  explicitPath?: string;
  agentDir?: string;
  maxDepth?: number;
  maxFiles?: number;
}

function assertRegularFile(file: string): void {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) throw new ReconcileCommandError(`journal must not be a symlink: ${file}`, 'UNSAFE_JOURNAL');
  if (!stat.isFile()) throw new ReconcileCommandError(`journal is not a file: ${file}`, 'UNSAFE_JOURNAL');
}

function collectJournalCandidates(directory: string, depth: number, maxDepth: number, maxFiles: number, output: string[]): void {
  if (depth > maxDepth || output.length >= maxFiles) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (output.length >= maxFiles) return;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) collectJournalCandidates(full, depth + 1, maxDepth, maxFiles, output);
    else if (entry.isFile() && entry.name === 'commands.jsonl') output.push(full);
  }
}

export function resolveCommandJournal(commandId: string, options: JournalLookupOptions = {}): string {
  if (options.explicitPath !== undefined) {
    assertRegularFile(options.explicitPath);
    if (new CommandJournal(options.explicitPath).get(commandId) === undefined) {
      throw new ReconcileCommandError(`command not found in ${options.explicitPath}`, 'COMMAND_NOT_FOUND');
    }
    return options.explicitPath;
  }
  const agentDir = options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
  const root = path.join(agentDir, 'subagents');
  let rootStat: Stats;
  try {
    rootStat = lstatSync(root);
  } catch {
    throw new ReconcileCommandError(`no subagent storage at ${root}; pass --journal`, 'NO_STORAGE');
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new ReconcileCommandError(`unsafe subagent storage root: ${root}`, 'UNSAFE_STORAGE');
  }
  const candidates: string[] = [];
  collectJournalCandidates(root, 0, options.maxDepth ?? 5, options.maxFiles ?? 512, candidates);
  const matches: string[] = [];
  for (const candidate of candidates) {
    try {
      if (new CommandJournal(candidate).get(commandId) !== undefined) matches.push(candidate);
    } catch (error) {
      if (error instanceof CommandJournalError) continue;
      throw error;
    }
  }
  if (matches.length === 0) throw new ReconcileCommandError(`command not found under ${root}; pass --journal`, 'COMMAND_NOT_FOUND');
  if (matches.length > 1) throw new ReconcileCommandError(`command exists in multiple journals; pass --journal: ${matches.join(', ')}`, 'AMBIGUOUS_COMMAND');
  const only = matches[0];
  if (only === undefined) throw new ReconcileCommandError('command not found', 'COMMAND_NOT_FOUND');
  return only;
}

export interface ExecuteReconcileOptions {
  journalPath: string;
  commandId: string;
  decision: ReconciliationDecision;
  reason: string;
  confirmedBy: string;
}

export function executeReconcileCommand(options: ExecuteReconcileOptions): ReconciliationRecord {
  const journal = new CommandJournal(options.journalPath);
  const command = journal.get(options.commandId);
  if (command === undefined) throw new ReconcileCommandError(`command not found: ${options.commandId}`, 'COMMAND_NOT_FOUND');
  if (command.state === 'completed') throw new ReconcileCommandError(`completed command cannot be reconciled: ${options.commandId}`, 'COMMAND_COMPLETED');
  return journal.reconcile(options.commandId, options.decision, options.confirmedBy, options.reason);
}
