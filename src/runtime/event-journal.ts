import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface JournalEvent {
  runId: string;
  attemptId: string;
  sequence: number;
  event: unknown;
}

export class EventJournalError extends Error {
  code: string;
  constructor(message: string, code = 'EVENT_JOURNAL_ERROR') {
    super(message);
    this.name = 'EventJournalError';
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

export class EventJournal {
  readonly file: string;
  private readonly maxBytes: number;

  constructor(file: string, options: { maxBytes?: number } = {}) {
    this.file = path.resolve(file);
    this.maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
  }

  append(record: JournalEvent): void {
    if (!Number.isSafeInteger(record.sequence) || record.sequence < 1) {
      throw new EventJournalError('sequence must be a positive integer', 'INVALID_SEQUENCE');
    }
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

  load(afterSequence = 0): JournalEvent[] {
    if (!existsSync(this.file)) return [];
    const lines = readFileSync(this.file, 'utf8').split('\n');
    const events: JournalEvent[] = [];
    for (const [index, line] of lines.entries()) {
      if (line.length === 0) continue;
      let record: JournalEvent;
      try {
        record = JSON.parse(line) as JournalEvent;
      } catch (error) {
        throw new EventJournalError(`corrupt event line ${index + 1}: ${String(error)}`, 'CORRUPT_EVENT');
      }
      if (!Number.isSafeInteger(record.sequence) || record.sequence < 1) {
        throw new EventJournalError(`invalid event sequence on line ${index + 1}`, 'CORRUPT_EVENT');
      }
      if (record.sequence > afterSequence) events.push(record);
    }
    return events;
  }

  lastSequence(): number {
    return this.load().at(-1)?.sequence ?? 0;
  }

  private trim(): void {
    const events = this.load();
    const keep = events.slice(-Math.max(1, Math.floor(events.length / 2)));
    const dir = path.dirname(this.file);
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      for (const event of keep) writeSync(fd, `${JSON.stringify(event)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    fsyncDir(dir);
  }
}
