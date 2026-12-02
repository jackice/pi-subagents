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
  ownerPid?: number;
  ownerStart?: string;
  acquiredAt: number;
  expiresAt?: number;
  renewedAt?: number;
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

  acquire(input: Omit<LeaseRecord, 'acquiredAt' | 'expiresAt' | 'renewedAt'>, options: { takeover?: boolean; ttlMs?: number } = {}): LeaseRecord {
    if (input.epoch < 1 || !Number.isSafeInteger(input.epoch)) throw new LeaseError('epoch must be a positive safe integer', 'INVALID_EPOCH');
    const current = this.read();
    if (current !== undefined) {
      if (current.leaseId === input.leaseId && current.epoch === input.epoch) {
        if (current.expiresAt !== undefined && current.expiresAt <= Date.now()) {
          throw new LeaseError('controller lease expired', 'LEASE_EXPIRED');
        }
        return current;
      }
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
    const now = Date.now();
    const record: LeaseRecord = {
      ...input,
      acquiredAt: now,
      ...(options.ttlMs === undefined ? {} : { expiresAt: now + options.ttlMs }),
    };
    atomicWrite(this.recordPath, JSON.stringify(record, null, 2));
    return record;
  }

  renew(credentials: LeaseCredentials, ttlMs: number, now = Date.now()): LeaseRecord {
    const current = this.read();
    if (current === undefined) throw new LeaseError('controller lease required', 'LEASE_REQUIRED');
    assertLease(credentials, current, now);
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new LeaseError('ttlMs must be a positive integer', 'INVALID_TTL');
    const renewed: LeaseRecord = { ...current, expiresAt: now + ttlMs, renewedAt: now };
    atomicWrite(this.recordPath, JSON.stringify(renewed, null, 2));
    return renewed;
  }

  validate(credentials: LeaseCredentials, now = Date.now()): boolean {
    const current = this.read();
    if (current === undefined || current.leaseId !== credentials.leaseId || current.epoch !== credentials.epoch) return false;
    return current.expiresAt === undefined || current.expiresAt > now;
  }

  release(leaseId: string): void {
    const current = this.read();
    if (current === undefined || current.leaseId !== leaseId) return;
    rmSync(this.lockPath, { force: true });
    rmSync(this.recordPath, { force: true });
  }
}

export function assertLease(credentials: LeaseCredentials | undefined, current: LeaseRecord, now = Date.now()): LeaseCredentials {
  if (credentials === undefined) throw new LeaseError('controller lease required', 'LEASE_REQUIRED');
  if (credentials.leaseId !== current.leaseId || credentials.epoch !== current.epoch) {
    if (credentials.epoch < current.epoch) throw new LeaseError('controller epoch is stale', 'STALE_EPOCH');
    throw new LeaseError('controller lease does not match', 'FORBIDDEN');
  }
  if (current.expiresAt !== undefined && current.expiresAt <= now) {
    throw new LeaseError('controller lease expired', 'LEASE_EXPIRED');
  }
  return credentials;
}

export interface LeaseRenewal {
  stop(): void;
}

export function startLeaseRenewal(
  store: ControllerLeaseStore,
  credentials: LeaseCredentials,
  options: { ttlMs: number; intervalMs: number; onError?: (error: unknown) => void },
): LeaseRenewal {
  const timer = setInterval(() => {
    try {
      store.renew(credentials, options.ttlMs);
    } catch (error) {
      options.onError?.(error);
    }
  }, options.intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
