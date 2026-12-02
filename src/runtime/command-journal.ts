import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type CommandState = 'accepted' | 'completed' | 'unknown';
export type ReconciliationDecision = 'abandon' | 'unknown';

export interface ReconciliationRecord {
  commandId: string;
  decision: ReconciliationDecision;
  confirmedBy: string;
  reason: string;
  timestamp: number;
}

export interface CommandRecord {
  commandId: string;
  kind: 'steer' | 'cancel';
  payload: string;
  state: CommandState;
  result?: string;
  timestamp: number;
}

export class CommandJournalError extends Error {
  code: string;
  constructor(message: string, code = 'COMMAND_JOURNAL_ERROR') {
    super(message);
    this.name = 'CommandJournalError';
    this.code = code;
  }
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class CommandJournal {
  readonly file: string;
  private readonly maxBytes: number;

  constructor(file: string, options: { maxBytes?: number } = {}) {
    this.file = path.resolve(file);
    this.maxBytes = options.maxBytes ?? 1024 * 1024;
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
  }

  append(record: CommandRecord): void {
    if (record.commandId.trim().length === 0) throw new CommandJournalError('empty commandId', 'INVALID_COMMAND');
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const fd = openSync(this.file, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(record)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDir(path.dirname(this.file));
    if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) this.trim();
  }

  load(): Map<string, CommandRecord> {
    const result = new Map<string, CommandRecord>();
    if (!existsSync(this.file)) return result;
    const lines = readFileSync(this.file, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (line.length === 0) continue;
      let record: CommandRecord;
      try {
        record = JSON.parse(line) as CommandRecord;
      } catch (error) {
        throw new CommandJournalError(`corrupt command line ${index + 1}: ${String(error)}`, 'CORRUPT_COMMAND');
      }
      if (typeof record.commandId !== 'string' || record.commandId.length === 0) {
        throw new CommandJournalError(`invalid commandId on line ${index + 1}`, 'CORRUPT_COMMAND');
      }
      result.set(record.commandId, record);
    }
    return result;
  }

  get(commandId: string): CommandRecord | undefined {
    return this.load().get(commandId);
  }

  get reconciliationPath(): string {
    return `${this.file}.reconciliations.jsonl`;
  }

  readReconciliations(): Map<string, ReconciliationRecord> {
    const result = new Map<string, ReconciliationRecord>();
    if (!existsSync(this.reconciliationPath)) return result;
    const lines = readFileSync(this.reconciliationPath, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (line.length === 0) continue;
      let record: ReconciliationRecord;
      try {
        record = JSON.parse(line) as ReconciliationRecord;
      } catch (error) {
        throw new CommandJournalError(`corrupt reconciliation line ${index + 1}: ${String(error)}`, 'CORRUPT_RECONCILIATION');
      }
      result.set(record.commandId, record);
    }
    return result;
  }

  reconciliation(commandId: string): ReconciliationRecord | undefined {
    return this.readReconciliations().get(commandId);
  }

  reconcile(commandId: string, decision: ReconciliationDecision, confirmedBy: string, reason: string): ReconciliationRecord {
    const command = this.get(commandId);
    if (command === undefined) throw new CommandJournalError('command not found', 'COMMAND_NOT_FOUND');
    if (command.state === 'completed') throw new CommandJournalError('completed command cannot be reconciled', 'COMMAND_COMPLETED');
    const existing = this.reconciliation(commandId);
    if (existing !== undefined) return existing;
    const record: ReconciliationRecord = { commandId, decision, confirmedBy, reason, timestamp: Date.now() };
    mkdirSync(path.dirname(this.reconciliationPath), { recursive: true, mode: 0o700 });
    const fd = openSync(this.reconciliationPath, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(record)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDir(path.dirname(this.reconciliationPath));
    return record;
  }

  private trim(): void {
    const records = [...this.load().values()];
    const keepCount = Math.max(1, Math.floor(records.length / 2));
    const keep = records.slice(-keepCount);
    const stubs: CommandRecord[] = records.slice(0, -keepCount).map((record) => ({
      commandId: record.commandId,
      kind: record.kind,
      payload: record.payload,
      state: record.state,
      ...(record.result === undefined ? {} : { result: record.result }),
      timestamp: record.timestamp,
    }));
    const dir = path.dirname(this.file);
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      for (const record of [...stubs, ...keep]) writeSync(fd, `${JSON.stringify(record)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    fsyncDir(dir);
  }
}
