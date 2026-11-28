import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface LeaseCredentials {
  leaseId: string;
  epoch: number;
}

export interface LeaseRecord extends LeaseCredentials {
  sessionId: string;
  nonce: string;
  acquiredAt: number;
}

export class LeaseError extends Error {
  code: string;
  constructor(message: string, code = 'LEASE_ERROR') {
    super(message);
    this.name = 'LeaseError';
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

export class ControllerLeaseStore {
  readonly root: string;
  private readonly recordPath: string;
  private readonly lockPath: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    try {
      if (lstatSync(this.root).isSymbolicLink()) throw new LeaseError('lease root must not be a symlink', 'UNSAFE_PATH');
    } catch (error) {
      if (error instanceof LeaseError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.recordPath = path.join(this.root, 'controller.json');
    this.lockPath = path.join(this.root, 'controller.lock');
  }

  read(): LeaseRecord | undefined {
    if (!existsSync(this.recordPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.recordPath, 'utf8')) as LeaseRecord;
    } catch (error) {
      throw new LeaseError(`invalid controller.json: ${String(error)}`, 'CORRUPT_LEASE');
    }
  }

  acquire(input: Omit<LeaseRecord, 'acquiredAt'>, options: { takeover?: boolean } = {}): LeaseRecord {
    if (input.epoch < 1 || !Number.isSafeInteger(input.epoch)) throw new LeaseError('epoch must be a positive safe integer', 'INVALID_EPOCH');
    const current = this.read();
    if (current !== undefined) {
      if (current.leaseId === input.leaseId && current.epoch === input.epoch) return current;
      if (input.epoch <= current.epoch) throw new LeaseError('lease epoch is stale', 'STALE_EPOCH');
      if (options.takeover !== true) throw new LeaseError('controller lease is held', 'LEASE_HELD');
      rmSync(this.lockPath, { force: true });
    }
    let fd;
    try {
      fd = openSync(this.lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new LeaseError('controller lease is held', 'LEASE_HELD');
      throw error;
    }
    try {
      writeSync(fd, input.leaseId, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const record: LeaseRecord = { ...input, acquiredAt: Date.now() };
    atomicWrite(this.recordPath, JSON.stringify(record, null, 2));
    return record;
  }

  validate(credentials: LeaseCredentials): boolean {
    const current = this.read();
    return current !== undefined && current.leaseId === credentials.leaseId && current.epoch === credentials.epoch;
  }

  release(leaseId: string): void {
    const current = this.read();
    if (current === undefined || current.leaseId !== leaseId) return;
    rmSync(this.lockPath, { force: true });
    rmSync(this.recordPath, { force: true });
  }
}

export function assertLease(credentials: LeaseCredentials | undefined, current: LeaseRecord): LeaseCredentials {
  if (credentials === undefined) throw new LeaseError('controller lease required', 'LEASE_REQUIRED');
  if (credentials.leaseId !== current.leaseId || credentials.epoch !== current.epoch) {
    if (credentials.epoch < current.epoch) throw new LeaseError('controller epoch is stale', 'STALE_EPOCH');
    throw new LeaseError('controller lease does not match', 'FORBIDDEN');
  }
  return credentials;
}
