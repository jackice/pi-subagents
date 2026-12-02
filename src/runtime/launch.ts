import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type LaunchState = 'intent' | 'claimed' | 'ready' | 'interrupted' | 'unknown';

export interface LaunchIntent {
  runId: string;
  attemptId: string;
  nonce: string;
  manifestPath: string;
  createdAt: number;
  updatedAt: number;
  state: LaunchState;
  pid?: number;
  start?: string;
}

export interface ClaimRecord {
  pid: number;
  start: string;
  nonce: string;
  claimedAt: number;
}

export interface CleanupRecord {
  confirmedBy: string;
  reason: string;
  confirmedAt: number;
  launchState: LaunchState;
}

export class LaunchError extends Error {
  code: string;
  constructor(message: string, code = 'LAUNCH_ERROR') {
    super(message);
    this.name = 'LaunchError';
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

function atomicWrite(file: string, content: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  fsyncDir(dir);
}

export class LaunchStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    try {
      if (lstatSync(this.dir).isSymbolicLink()) throw new LaunchError('launch dir must not be a symlink', 'UNSAFE_PATH');
    } catch (error) {
      if (error instanceof LaunchError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  get launchPath(): string {
    return path.join(this.dir, 'launch.json');
  }

  get claimPath(): string {
    return path.join(this.dir, 'claim.json');
  }

  get cleanupPath(): string {
    return path.join(this.dir, 'cleanup.json');
  }

  readIntent(): LaunchIntent | undefined {
    if (!existsSync(this.launchPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.launchPath, 'utf8')) as LaunchIntent;
    } catch (error) {
      throw new LaunchError(`invalid launch.json: ${String(error)}`, 'CORRUPT_LAUNCH');
    }
  }

  readClaim(): ClaimRecord | undefined {
    if (!existsSync(this.claimPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.claimPath, 'utf8')) as ClaimRecord;
    } catch (error) {
      throw new LaunchError(`invalid claim.json: ${String(error)}`, 'CORRUPT_CLAIM');
    }
  }

  createIntent(input: Omit<LaunchIntent, 'createdAt' | 'updatedAt' | 'state'>): LaunchIntent {
    const now = Date.now();
    const intent: LaunchIntent = { ...input, state: 'intent', createdAt: now, updatedAt: now };
    const tmp = `${this.launchPath}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, JSON.stringify(intent, null, 2), undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(tmp, this.launchPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = this.readIntent();
      if (existing !== undefined && existing.nonce === input.nonce && existing.runId === input.runId && existing.attemptId === input.attemptId) return existing;
      throw new LaunchError('launch intent already exists', 'LAUNCH_EXISTS');
    } finally {
      unlinkSync(tmp);
    }
    fsyncDir(this.dir);
    return intent;
  }

  claim(input: Omit<ClaimRecord, 'claimedAt'>): ClaimRecord {
    const intent = this.readIntent();
    if (intent === undefined) throw new LaunchError('launch intent is missing', 'LAUNCH_MISSING');
    if (intent.nonce !== input.nonce) throw new LaunchError('launch nonce mismatch', 'NONCE_MISMATCH');
    let fd;
    try {
      fd = openSync(this.claimPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new LaunchError('launch already claimed', 'LAUNCH_CLAIMED');
      throw error;
    }
    const claimed = { ...input, claimedAt: Date.now() };
    try {
      writeSync(fd, JSON.stringify(claimed), undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    atomicWrite(this.launchPath, JSON.stringify({ ...intent, state: 'claimed', pid: input.pid, start: input.start, updatedAt: Date.now() }, null, 2));
    return claimed;
  }

  readCleanup(): CleanupRecord | undefined {
    if (!existsSync(this.cleanupPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.cleanupPath, 'utf8')) as CleanupRecord;
    } catch (error) {
      throw new LaunchError(`invalid cleanup.json: ${String(error)}`, 'CORRUPT_CLEANUP');
    }
  }

  confirmCleanup(input: { confirmedBy: string; reason: string }): CleanupRecord {
    const intent = this.readIntent();
    if (intent === undefined) throw new LaunchError('launch intent is missing', 'LAUNCH_MISSING');
    const existing = this.readCleanup();
    if (existing !== undefined) return existing;
    const record: CleanupRecord = {
      confirmedBy: input.confirmedBy,
      reason: input.reason,
      confirmedAt: Date.now(),
      launchState: intent.state,
    };
    atomicWrite(this.cleanupPath, JSON.stringify(record, null, 2));
    return record;
  }

  markReady(pid: number, start: string): LaunchIntent {
    const intent = this.readIntent();
    if (intent === undefined) throw new LaunchError('launch intent is missing', 'LAUNCH_MISSING');
    const next: LaunchIntent = { ...intent, state: 'ready', pid, start, updatedAt: Date.now() };
    atomicWrite(this.launchPath, JSON.stringify(next, null, 2));
    return next;
  }

  classify(alive: boolean, start: string | undefined): LaunchState {
    const intent = this.readIntent();
    if (intent === undefined) return 'unknown';
    const claim = this.readClaim();
    if (claim === undefined) return 'unknown';
    if (!alive) return 'interrupted';
    if (start === undefined || start !== claim.start) return 'unknown';
    return intent.state === 'ready' ? 'ready' : 'claimed';
  }
}
