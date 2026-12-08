import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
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
  private readonly maxSegments: number;

  constructor(file: string, options: { maxBytes?: number; maxSegments?: number } = {}) {
    this.file = path.resolve(file);
    this.maxBytes = options.maxBytes ?? 1024 * 1024;
    this.maxSegments = Math.max(1, options.maxSegments ?? 4);
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
  }

  private segmentPath(index: number): string {
    return `${this.file}.${index}`;
  }

  private get stubsPath(): string {
    return `${this.file}.stubs.jsonl`;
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
    if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) this.rotate();
  }

  load(): Map<string, CommandRecord> {
    const result = new Map<string, CommandRecord>();
    const files: string[] = [];
    if (existsSync(this.stubsPath)) files.push(this.stubsPath);
    for (let index = this.maxSegments; index >= 1; index -= 1) {
      const file = this.segmentPath(index);
      if (existsSync(file)) files.push(file);
    }
    if (existsSync(this.file)) files.push(this.file);
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n');
      for (const [index, line] of lines.entries()) {
        if (line.length === 0) continue;
        let record: CommandRecord;
        try {
          record = JSON.parse(line) as CommandRecord;
        } catch (error) {
          throw new CommandJournalError(`corrupt command line ${index + 1} in ${path.basename(file)}: ${String(error)}`, 'CORRUPT_COMMAND');
        }
        if (typeof record.commandId !== 'string' || record.commandId.length === 0) {
          throw new CommandJournalError(`invalid commandId on line ${index + 1} in ${path.basename(file)}`, 'CORRUPT_COMMAND');
        }
        result.set(record.commandId, record);
      }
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

  private rotate(): void {
    const oldest = this.segmentPath(this.maxSegments);
    if (existsSync(oldest)) {
      this.absorb(oldest);
      unlinkSync(oldest);
    }
    for (let index = this.maxSegments - 1; index >= 1; index -= 1) {
      const from = this.segmentPath(index);
      if (existsSync(from)) renameSync(from, this.segmentPath(index + 1));
    }
    renameSync(this.file, this.segmentPath(1));
    fsyncDir(path.dirname(this.file));
  }

  /** 被淘汰段的最新状态进入 stubs，保证 commandId 去重与终态不随分段丢失。 */
  private absorb(file: string): void {
    const states = new Map<string, CommandRecord>();
    if (existsSync(this.stubsPath)) {
      for (const line of readFileSync(this.stubsPath, 'utf8').split('\n')) {
        if (line.length === 0) continue;
        const record = JSON.parse(line) as CommandRecord;
        states.set(record.commandId, record);
      }
    }
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.length === 0) continue;
      const record = JSON.parse(line) as CommandRecord;
      states.set(record.commandId, record);
    }
    const dir = path.dirname(this.file);
    const tmp = `${this.stubsPath}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      for (const record of states.values()) writeSync(fd, `${JSON.stringify(record)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.stubsPath);
    fsyncDir(dir);
  }
}
