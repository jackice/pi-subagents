import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { mkdirSync } from 'node:fs';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function processStart(pid: number): string | null {
  try {
    const value = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return value.length === 0 ? null : value;
  } catch {
    return null;
  }
}

export class GlobalCapacity {
  readonly dir: string;
  readonly max: number;

  constructor(dir: string, max: number) {
    this.dir = path.resolve(dir);
    this.max = max;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private slot(index: number): string {
    return path.join(this.dir, `slot-${index}.json`);
  }

  tryAcquire(runId: string): boolean {
    for (let index = 0; index < this.max; index += 1) {
      const slot = this.slot(index);
      const tmp = `${slot}.${process.pid}.${randomUUID()}.tmp`;
      try {
        const fd = openSync(tmp, 'wx', 0o600);
        try {
          writeSync(fd, JSON.stringify({ runId, pid: process.pid, start: processStart(process.pid) }), undefined, 'utf8');
          fsyncSync(fd);
        } finally { closeSync(fd); }
        linkSync(tmp, slot);
        unlinkSync(tmp);
        return true;
      } catch {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        if (!existsSync(slot)) continue;
        try {
          const record = JSON.parse(readFileSync(slot, 'utf8')) as { pid?: number; start?: string };
          if (record.pid !== undefined && record.start !== undefined && processStart(record.pid) === record.start) continue;
          if (record.pid !== undefined && record.start == null && alive(record.pid)) continue;
          unlinkSync(slot);
          index -= 1;
        } catch {
          // corrupt slot is treated as stale
          try { unlinkSync(slot); } catch { /* ignore */ }
          index -= 1;
        }
      }
    }
    return false;
  }

  release(runId: string): void {
    for (let index = 0; index < this.max; index += 1) {
      const slot = this.slot(index);
      try {
        const record = JSON.parse(readFileSync(slot, 'utf8')) as { runId?: string };
        if (record.runId === runId) unlinkSync(slot);
      } catch { /* absent */ }
    }
  }
}
