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
 * 每个 operationId 的准入代际与结果持久保存在 owner 记录中：
 * old operations can never revive; only an exact lost-ACK replay of the current active
 * generation may rotate the controller token.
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

export type OwnerErrorCode =
  | 'OWNER_ACTIVE'
  | 'OWNER_CLOSED'
  | 'OWNER_RELEASED'
  | 'OWNER_TOKEN'
  | 'OWNER_UNKNOWN'
  | 'OWNER_BUSY'
  | 'OWNER_OPERATION_CONFLICT'
  | 'OWNER_MIGRATION_REQUIRED'
  | 'CORRUPT_OWNER';

export class OwnerError extends Error {
  readonly code: OwnerErrorCode;

  constructor(code: OwnerErrorCode, message: string) {
    super(message);
    this.name = 'OwnerError';
    this.code = code;
  }
}

type OwnerOperationOutcome = 'active' | 'released' | 'superseded' | 'closed';

interface OwnerOperationEntry {
  readonly kind: 'open' | 'acquire';
  readonly operationId: string;
  readonly nonce: string;
  readonly generation: number;
  readonly outcome: OwnerOperationOutcome;
}

type OwnerOperations = Record<string, OwnerOperationEntry>;

interface StoredOwner extends OwnerRecord {
  readonly tokenHash: string | null;
  readonly operations: OwnerOperations;
  /** True for pre-history schema records; new control acquisitions must fail closed until a new owner/epoch is initialized. */
  readonly legacy?: boolean;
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

function operationKey(kind: 'open' | 'acquire', operationId: string): string {
  return `${kind}:${operationId}`;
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
        const operations: OwnerOperations = {
          [operationKey('open', input.operationId)]: {
            kind: 'open', operationId: input.operationId, nonce: input.nonce, generation: 1, outcome: 'active',
          },
        };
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
          operations,
        };
        this.write(record);
        return { record: this.publicRecord(record), token, created: true };
      }
      if (existing.state === 'closed') throw new OwnerError('OWNER_CLOSED', `owner ${input.ownerRef} is closed`);
      if (existing.legacy === true) throw new OwnerError('OWNER_MIGRATION_REQUIRED', `owner ${input.ownerRef} predates operation history; initialize a new ownerRef/epoch`);
      const key = operationKey('open', input.operationId);
      const prior = existing.operations[key];
      if (prior !== undefined) {
        if (prior.generation !== existing.generation) {
          if (existing.state === 'released') throw new OwnerError('OWNER_RELEASED', `owner ${input.ownerRef} was released; acquire a new generation`);
          return { record: this.publicRecord(existing), created: false };
        }
        if (existing.state === 'released') throw new OwnerError('OWNER_RELEASED', `owner ${input.ownerRef} was released; acquire a new generation`);
        if (prior.nonce !== input.nonce || existing.openOperationId !== input.operationId || existing.nonce !== input.nonce) {
          return { record: this.publicRecord(existing), created: false };
        }
        const token = randomUUID();
        const record: StoredOwner = { ...existing, tokenHash: hashToken(token), updatedAt: Date.now() };
        this.write(record);
        return { record: this.publicRecord(record), token, created: false };
      }
      if (existing.state === 'released') throw new OwnerError('OWNER_RELEASED', `owner ${input.ownerRef} was released; acquire a new generation`);
      if (existing.openOperationId === input.operationId && existing.nonce === input.nonce) {
        // Legacy record without operation history: record the identity before rotating.
        const token = randomUUID();
        const operations = this.withOperation(existing.operations, {
          kind: 'open', operationId: input.operationId, nonce: input.nonce, generation: existing.generation, outcome: 'active',
        });
        const record: StoredOwner = { ...existing, operations, tokenHash: hashToken(token), updatedAt: Date.now() };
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
      if (existing.legacy === true) throw new OwnerError('OWNER_MIGRATION_REQUIRED', `owner ${input.ownerRef} predates operation history; initialize a new ownerRef/epoch`);
      const key = operationKey('acquire', input.operationId);
      const prior = existing.operations[key];
      if (prior !== undefined) {
        if (prior.nonce !== input.nonce) {
          throw new OwnerError('OWNER_OPERATION_CONFLICT', `acquire operation ${input.operationId} was recorded with a different nonce`);
        }
        const current = existing.generation === prior.generation
          && existing.acquireOperationId === input.operationId
          && existing.nonce === input.nonce
          && existing.state === 'active';
        if (!current) {
          throw new OwnerError('OWNER_RELEASED', `acquire operation ${input.operationId} was already released or superseded; use a new operationId`);
        }
        // Lost-ACK recovery for the exact current generation: rotate token without advancing generation.
        const token = randomUUID();
        const operations = this.withOperation(existing.operations, { ...prior, outcome: 'active' });
        const record: StoredOwner = { ...existing, operations, tokenHash: hashToken(token), updatedAt: Date.now() };
        this.write(record);
        return { record: this.publicRecord(record), token, created: false };
      }
      if (existing.state === 'active') {
        if (existing.acquireOperationId === input.operationId) {
          if (existing.nonce !== input.nonce) {
            throw new OwnerError('OWNER_OPERATION_CONFLICT', `acquire operation ${input.operationId} was recorded with a different nonce`);
          }
          // Legacy record without operation history: record the identity before rotating.
          const token = randomUUID();
          const operations = this.withOperation(existing.operations, {
            kind: 'acquire', operationId: input.operationId, nonce: input.nonce, generation: existing.generation, outcome: 'active',
          });
          const record: StoredOwner = { ...existing, operations, tokenHash: hashToken(token), updatedAt: Date.now() };
          this.write(record);
          return { record: this.publicRecord(record), token, created: false };
        }
        throw new OwnerError('OWNER_ACTIVE', `owner ${input.ownerRef} is still active`);
      }
      if (existing.acquireOperationId === input.operationId) {
        if (existing.nonce !== input.nonce) {
          throw new OwnerError('OWNER_OPERATION_CONFLICT', `acquire operation ${input.operationId} was recorded with a different nonce`);
        }
        throw new OwnerError('OWNER_RELEASED', `acquire operation ${input.operationId} was already released; use a new operationId`);
      }
      const token = randomUUID();
      const generation = existing.generation + 1;
      const superseded = Object.fromEntries(Object.entries(existing.operations).map(([entryKey, entry]) => [
        entryKey,
        entry.outcome === 'active' ? { ...entry, outcome: 'superseded' as const } : entry,
      ])) as OwnerOperations;
      const operations = this.withOperation(superseded, {
        kind: 'acquire', operationId: input.operationId, nonce: input.nonce, generation, outcome: 'active',
      });
      const record: StoredOwner = {
        ...existing,
        generation,
        state: 'active',
        nonce: input.nonce,
        acquireOperationId: input.operationId,
        tokenHash: hashToken(token),
        operations,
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
      const operations = Object.fromEntries(Object.entries(existing.operations).map(([entryKey, entry]) => [
        entryKey,
        entry.outcome === 'active' ? { ...entry, outcome: 'released' as const } : entry,
      ])) as OwnerOperations;
      this.write({ ...existing, state: 'released', operations, updatedAt: Date.now() });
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
      const operations = Object.fromEntries(Object.entries(existing.operations).map(([entryKey, entry]) => [
        entryKey,
        { ...entry, outcome: 'closed' as const },
      ])) as OwnerOperations;
      const record: StoredOwner = { ...existing, state: 'closed', tokenHash: null, operations, updatedAt: Date.now() };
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
      const operations = Object.fromEntries(Object.entries(existing.operations).map(([entryKey, entry]) => [
        entryKey,
        { ...entry, outcome: 'closed' as const },
      ])) as OwnerOperations;
      const record: StoredOwner = { ...existing, state: 'closed', tokenHash: null, operations, updatedAt: Date.now() };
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

  private withOperation(operations: OwnerOperations, entry: OwnerOperationEntry): OwnerOperations {
    return { ...operations, [operationKey(entry.kind, entry.operationId)]: entry };
  }

  private publicRecord(stored: StoredOwner): OwnerRecord {
    const { tokenHash: _tokenHash, operations: _operations, legacy: _legacy, ...record } = stored;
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
    const legacy = value.legacy === true || value.operations === undefined;
    const operations: OwnerOperations = {};
    if (value.operations !== undefined) {
      if (typeof value.operations !== 'object' || value.operations === null || Array.isArray(value.operations)) {
        throw new OwnerError('CORRUPT_OWNER', 'owner operation history is invalid');
      }
      for (const [key, raw] of Object.entries(value.operations as Record<string, unknown>)) {
        if (raw === null || typeof raw !== 'object') throw new OwnerError('CORRUPT_OWNER', 'owner operation entry is invalid');
        const entry = raw as Partial<OwnerOperationEntry>;
        if ((entry.kind !== 'open' && entry.kind !== 'acquire')
          || typeof entry.operationId !== 'string' || typeof entry.nonce !== 'string'
          || typeof entry.generation !== 'number' || !Number.isInteger(entry.generation) || entry.generation < 1
          || !['active', 'released', 'superseded', 'closed'].includes(entry.outcome as string)
          || key !== operationKey(entry.kind, entry.operationId)) {
          throw new OwnerError('CORRUPT_OWNER', 'owner operation entry identity is invalid');
        }
        operations[key] = {
          kind: entry.kind,
          operationId: entry.operationId,
          nonce: entry.nonce,
          generation: entry.generation,
          outcome: entry.outcome as OwnerOperationOutcome,
        };
      }
    }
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
      operations,
      ...(legacy ? { legacy: true } : {}),
    };
  }

  private write(record: StoredOwner): void {
    ensurePrivateDir(this.root);
    atomicWriteFile(this.fileOf(record.ownerRef), `${JSON.stringify(record, null, 2)}\n`);
  }
}
