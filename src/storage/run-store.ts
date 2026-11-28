import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRun } from '../runtime/subagent-service.ts';

export class RunStore {
  readonly file: string;
  private readonly runs = new Map<string, AgentRun>();

  constructor(agentDir: string) {
    this.file = path.join(agentDir, 'subagents', 'runtime', 'runs.json');
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isRun(item)) this.runs.set(item.runId, item);
        }
      }
    } catch {
      // A corrupt snapshot is ignored; live runs still work.
    }
  }

  list(): AgentRun[] {
    return [...this.runs.values()].sort((left, right) => right.queuedAt - left.queuedAt);
  }

  save(run: AgentRun): void {
    this.runs.set(run.runId, { ...run, usage: { ...run.usage } });
    const dir = path.dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify([...this.runs.values()], null, 2), undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    const dirFd = openSync(dir, 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }
}

function isRun(value: unknown): value is AgentRun {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.runId === 'string'
    && typeof record.attemptId === 'string'
    && typeof record.agentId === 'string'
    && typeof record.state === 'string';
}
