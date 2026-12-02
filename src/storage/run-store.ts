import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRun } from '../runtime/subagent-service.ts';
import type { BackendResult } from '../runtime/subagent-service.ts';

export class RunStore {
  readonly file: string;
  private readonly agentDir: string;
  private readonly runs = new Map<string, AgentRun>();

  constructor(agentDir: string) {
    this.agentDir = agentDir;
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
    this.adoptDetachedResults(agentDir);
  }

  private adoptDetachedResults(agentDir: string): void {
    let changed = false;
    for (const run of this.runs.values()) {
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state)) continue;
      const resultPath = path.join(agentDir, 'subagents', 'runs', run.runId, 'attempts', run.attemptId, 'result.json');
      if (!existsSync(resultPath)) continue;
      try {
        const result = JSON.parse(readFileSync(resultPath, 'utf8')) as BackendResult;
        run.state = result.error === undefined ? 'succeeded' : result.error === 'cancelled' ? 'cancelled' : result.error === 'interrupted' ? 'interrupted' : 'failed';
        run.output = result.output;
        run.structured = result.structured;
        run.error = result.error;
        run.sessionPath = result.sessionPath;
        run.usage = { completeness: 'partial', ...result.usage };
        run.cleanup = result.error === undefined ? 'confirmed' : 'unknown';
        run.endedAt = Date.now();
        run.revision += 1;
        changed = true;
      } catch {
        // Leave the run running; service.restore will mark it interrupted.
      }
    }
    if (changed) this.save([...this.runs.values()][0] as AgentRun);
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
    this.saveAttempt(run);
    const dirFd = openSync(dir, 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }

  private saveAttempt(run: AgentRun): void {
    const dir = path.join(this.agentDir, 'subagents', 'runs', run.runId, 'attempts', run.attemptId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'run.json');
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify(run, null, 2), undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  }
}

function isRun(value: unknown): value is AgentRun {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
  return typeof record.runId === 'string' && SAFE_ID.test(record.runId) && !record.runId.includes('..')
    && typeof record.attemptId === 'string' && SAFE_ID.test(record.attemptId) && !record.attemptId.includes('..')
    && typeof record.agentId === 'string'
    && typeof record.state === 'string';
}
