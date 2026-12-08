import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';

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

/**
 * 分段 journal：当前文件 + `.1..N` 只读旧段。超过预算时原子 rename 轮转，
 * 不再像旧实现那样重写文件并丢弃一半事件；读取按最旧→最新段合并。
 */
export class EventJournal {
  readonly file: string;
  private readonly maxBytes: number;
  private readonly maxSegments: number;

  constructor(file: string, options: { maxBytes?: number; maxSegments?: number } = {}) {
    this.file = path.resolve(file);
    this.maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
    this.maxSegments = Math.max(1, options.maxSegments ?? 4);
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
  }

  segmentPath(index: number): string {
    return `${this.file}.${index}`;
  }

  private segmentsOldestFirst(): string[] {
    const files: string[] = [];
    for (let index = this.maxSegments; index >= 1; index -= 1) {
      const file = this.segmentPath(index);
      if (existsSync(file)) files.push(file);
    }
    if (existsSync(this.file)) files.push(this.file);
    return files;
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
    if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) this.rotate();
  }

  load(afterSequence = 0): JournalEvent[] {
    const events: JournalEvent[] = [];
    let previous = 0;
    for (const file of this.segmentsOldestFirst()) {
      const lines = readFileSync(file, 'utf8').split('\n');
      for (const [index, line] of lines.entries()) {
        if (line.length === 0) continue;
        let record: JournalEvent;
        try {
          record = JSON.parse(line) as JournalEvent;
        } catch (error) {
          throw new EventJournalError(`corrupt event line ${index + 1} in ${path.basename(file)}: ${String(error)}`, 'CORRUPT_EVENT');
        }
        if (!Number.isSafeInteger(record.sequence) || record.sequence < 1) {
          throw new EventJournalError(`invalid event sequence on line ${index + 1} in ${path.basename(file)}`, 'CORRUPT_EVENT');
        }
        if (record.sequence <= previous) {
          throw new EventJournalError(`event sequence regressed at ${record.sequence} in ${path.basename(file)}`, 'CORRUPT_EVENT_ORDER');
        }
        previous = record.sequence;
        if (record.sequence > afterSequence) events.push(record);
      }
    }
    return events;
  }

  lastSequence(): number {
    return this.load().at(-1)?.sequence ?? 0;
  }

  private rotate(): void {
    const oldest = this.segmentPath(this.maxSegments);
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let index = this.maxSegments - 1; index >= 1; index -= 1) {
      const from = this.segmentPath(index);
      if (existsSync(from)) renameSync(from, this.segmentPath(index + 1));
    }
    renameSync(this.file, this.segmentPath(1));
    fsyncDir(path.dirname(this.file));
  }
}
