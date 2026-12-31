import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { RuntimePaths } from '../runtime/paths.ts';
import { withRuntimeLockRetry } from '../runtime/lock.ts';
import { atomicWriteFile, ensurePrivateDir } from './atomic.ts';

/**
 * 通用 controller owner fence（H1-03）。
 *
 * 每次 open/acquire 只把明文 token 返回给成功取得控制权的实例；磁盘仅保存 hash。
 * 丢失 ACK 时，同 owner/operation/nonce 重新 open 会轮换 token 并保持 generation；
 * 不同 nonce 只返回回执，不返回 token。release 后 acquire 递增 generation，旧 token 失效。
 */
export type OwnerState = 'active' | 'released' | 'closed';

export interface OwnerRecord {
  readonly version: 1;
  readonly ownerRef: string;
  readonly generation: number;
  readonly state: OwnerState;
  readonly nonce: string;
  readonly openOperationId: string;
  readonly acquireOperationId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface OwnerReceipt {
  readonly record: OwnerRecord;
  readonly token?: string;
  readonly created: boolean;
}

export type OwnerErrorCode = 'OWNER_ACTIVE' | 'OWNER_CLOSED' | 'OWNER_RELEASED' | 'OWNER_TOKEN' | 'OWNER_UNKNOWN' | 'OWNER_BUSY' | 'CORRUPT_OWNER';

export class OwnerError extends Error {
  readonly code: OwnerErrorCode;

  constructor(code: OwnerErrorCode, message: string) {
    super(message);
    this.name = 'OwnerError';
    this.code = code;
  }
}

interface StoredOwner extends OwnerRecord {
  readonly tokenHash: string | null;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function assertSafe(value: string, what: string): void {
  if (!SAFE_ID.test(value) || value.includes('..')) throw new OwnerError('CORRUPT_OWNER', `unsafe ${what}: ${JSON.stringify(value)}`);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sameHash(left: string | null | undefined, right: string | null | undefined): boolean {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  try {
    return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
  } catch {
    return false;
  }
}

export class OwnerStore {
  readonly root: string;
  private readonly agentDir: string;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
    this.root = new RuntimePaths(agentDir, 'v2').ownersRoot;
  }

  private fileOf(ownerRef: string): string {
    assertSafe(ownerRef, 'ownerRef');
    return path.join(this.root, `${createHash('sha256').update(ownerRef).digest('hex')}.json`);
  }

  open(input: { ownerRef: string; operationId: string; nonce: string }): OwnerReceipt {
    assertSafe(input.ownerRef, 'ownerRef');
    assertSafe(input.operationId, 'operationId');
    assertSafe(input.nonce, 'nonce');
    return withRuntimeLockRetry(this.agentDir, () => {
      const existing = this.readStored(input.ownerRef);
      if (existing === undefined) {
        const now = Date.now();
        const token = randomUUID();
        const record: StoredOwner = {
          version: 1,
          ownerRef: input.ownerRef,
          generation: 1,
          state: 'active',
          nonce: input.nonce,
          openOperationId: input.operationId,
          createdAt: now,
          updatedAt: now,
          tokenHash: hashToken(token),
        };
        this.write(record);
        return { record: this.publicRecord(record), token, created: true };
      }
      if (existing.state === 'closed') throw new OwnerError('OWNER_CLOSED', `owner ${input.ownerRef} is closed`);
      if (existing.state === 'released') throw new OwnerError('OWNER_RELEASED', `owner ${input.ownerRef} was released; acquire a new generation`);
      if (existing.openOperationId === input.operationId && existing.nonce === input.nonce) {
        // 同一 active 控制者的丢 ACK 恢复：轮换 token，旧 token 立即失效。
        const token = randomUUID();
        const record: StoredOwner = { ...existing, tokenHash: hashToken(token), updatedAt: Date.now() };
        this.write(record);
        return { record: this.publicRecord(record), token, created: false };
      }
      return { record: this.publicRecord(existing), created: false };
    });
  }

  acquire(input: { ownerRef: string; operationId: string; nonce: string }): OwnerReceipt {
    assertSafe(input.ownerRef, 'ownerRef');
    assertSafe(input.operationId, 'operationId');
    assertSafe(input.nonce, 'nonce');
    return withRuntimeLockRetry(this.agentDir, () => {
      const existing = this.readStored(input.ownerRef);
      if (existing === undefined) throw new OwnerError('OWNER_UNKNOWN', `owner ${input.ownerRef} has no record`);
      if (existing.state === 'closed') throw new OwnerError('OWNER_CLOSED', `owner ${input.ownerRef} is closed`);
      const sameAcquire = existing.acquireOperationId === input.operationId && existing.nonce === input.nonce;
      if (existing.state === 'released' && sameAcquire) {
        throw new OwnerError('OWNER_RELEASED', `acquire operation ${input.operationId} was already released; use a new operationId`);
      }
      if (existing.state === 'active') {
        if (!sameAcquire) throw new OwnerError('OWNER_ACTIVE', `owner ${input.ownerRef} is still active`);
        // Lost-ACK recovery for the same acquire generation: rotate the controller token without advancing generation.
        const token = randomUUID();
        const record: StoredOwner = { ...existing, tokenHash: hashToken(token), updatedAt: Date.now() };
        this.write(record);
        return { record: this.publicRecord(record), token, created: false };
      }
      const token = randomUUID();
      const record: StoredOwner = {
        ...existing,
        generation: existing.generation + 1,
        state: 'active',
        nonce: input.nonce,
        acquireOperationId: input.operationId,
        tokenHash: hashToken(token),
        updatedAt: Date.now(),
      };
      this.write(record);
      return { record: this.publicRecord(record), token, created: false };
    });
  }

  release(input: { ownerRef: string; token: string }): boolean {
    return withRuntimeLockRetry(this.agentDir, () => {
      const existing = this.readStored(input.ownerRef);
      if (existing === undefined) throw new OwnerError('OWNER_UNKNOWN', `owner ${input.ownerRef} has no record`);
      if (existing.state === 'closed') throw new OwnerError('OWNER_CLOSED', `owner ${input.ownerRef} is closed`);
      if (existing.state === 'released') {
        if (!sameHash(existing.tokenHash, hashToken(input.token))) throw new OwnerError('OWNER_TOKEN', 'released owner token does not match');
        return true;
      }
      if (!sameHash(existing.tokenHash, hashToken(input.token))) throw new OwnerError('OWNER_TOKEN', 'owner token does not match the active controller');
      this.write({ ...existing, state: 'released', updatedAt: Date.now() });
      return true;
    });
  }

  close(input: { ownerRef: string; token: string; guard?: () => string | undefined }): OwnerRecord {
    return withRuntimeLockRetry(this.agentDir, () => {
      const existing = this.readStored(input.ownerRef);
      if (existing === undefined) throw new OwnerError('OWNER_UNKNOWN', `owner ${input.ownerRef} has no record`);
      if (existing.state === 'closed') return this.publicRecord(existing);
      if (existing.state === 'active') throw new OwnerError('OWNER_ACTIVE', `owner ${input.ownerRef} must be released before close`);
      if (!sameHash(existing.tokenHash, hashToken(input.token))) throw new OwnerError('OWNER_TOKEN', 'released owner token does not match');
      // Busy check and close commit share one runtime lock with admission commits.
      const busy = input.guard?.();
      if (busy !== undefined) throw new OwnerError('OWNER_BUSY', busy);
      const record: StoredOwner = { ...existing, state: 'closed', tokenHash: null, updatedAt: Date.now() };
      this.write(record);
      return this.publicRecord(record);
    });
  }

  /** 离线迁移专用：仅在显式 offline-confirm 且已备份后关闭无 token 的残留 owner。 */
  offlineClose(ownerRef: string): OwnerRecord {
    assertSafe(ownerRef, 'ownerRef');
    return withRuntimeLockRetry(this.agentDir, () => {
      const existing = this.readStored(ownerRef);
      if (existing === undefined) throw new OwnerError('OWNER_UNKNOWN', `owner ${ownerRef} has no record`);
      if (existing.state === 'closed') return this.publicRecord(existing);
      const record: StoredOwner = { ...existing, state: 'closed', tokenHash: null, updatedAt: Date.now() };
      this.write(record);
      return this.publicRecord(record);
    });
  }

  authenticate(ownerRef: string, token: string): boolean {
    const existing = this.readStored(ownerRef);
    return existing !== undefined && existing.state === 'active' && sameHash(existing.tokenHash, hashToken(token));
  }

  read(ownerRef: string): OwnerRecord | undefined {
    const stored = this.readStored(ownerRef);
    return stored === undefined ? undefined : this.publicRecord(stored);
  }

  private publicRecord(stored: StoredOwner): OwnerRecord {
    const { tokenHash: _tokenHash, ...record } = stored;
    return record;
  }

  private readStored(ownerRef: string): StoredOwner | undefined {
    const file = this.fileOf(ownerRef);
    if (!existsSync(file)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new OwnerError('CORRUPT_OWNER', `owner record is not valid JSON: ${file}`);
    }
    const value = parsed as Partial<StoredOwner> | null;
    if (typeof value !== 'object' || value === null) throw new OwnerError('CORRUPT_OWNER', 'owner record must be an object');
    if (value.version !== 1 || value.ownerRef !== ownerRef) throw new OwnerError('CORRUPT_OWNER', 'owner record identity mismatch');
    if (typeof value.generation !== 'number' || !Number.isInteger(value.generation) || value.generation < 1) throw new OwnerError('CORRUPT_OWNER', 'owner generation is invalid');
    if (value.state !== 'active' && value.state !== 'released' && value.state !== 'closed') throw new OwnerError('CORRUPT_OWNER', 'owner state is invalid');
    if (typeof value.nonce !== 'string' || typeof value.openOperationId !== 'string') throw new OwnerError('CORRUPT_OWNER', 'owner identity is invalid');
    if (value.state === 'active' && typeof value.tokenHash !== 'string') throw new OwnerError('CORRUPT_OWNER', 'active owner has no token hash');
    if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') throw new OwnerError('CORRUPT_OWNER', 'owner timestamps are invalid');
    return {
      version: 1,
      ownerRef,
      generation: value.generation,
      state: value.state,
      nonce: value.nonce,
      openOperationId: value.openOperationId,
      ...(typeof value.acquireOperationId === 'string' ? { acquireOperationId: value.acquireOperationId } : {}),
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      tokenHash: typeof value.tokenHash === 'string' ? value.tokenHash : null,
    };
  }

  private write(record: StoredOwner): void {
    ensurePrivateDir(this.root);
    atomicWriteFile(this.fileOf(record.ownerRef), `${JSON.stringify(record, null, 2)}\n`);
  }
}
