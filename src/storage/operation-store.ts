import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { RuntimePaths } from '../runtime/paths.ts';
import { ensurePrivateDir, writeOnceFile } from './atomic.ts';

/**
 * 持久 operation receipt（H1-02）。
 *
 * 目录按 owner 哈希与 operationId 直接寻址，不做历史目录扫描：
 *   <agentDir>/subagents/runtime-v2/operations/prepared/<ownerHash>/<operationId>.json
 *   <agentDir>/subagents/runtime-v2/operations/receipts/<ownerHash>/<operationId>.json
 *
 * prepared 是首次派发前的 durable intent；receipt 一旦写入不可改写。两者都以
 * write-once + fsync 落盘，损坏一律 fail closed，不当作 absent。
 */
export interface OperationMember {
  readonly index: number;
  readonly runId: string;
  readonly attemptId: string;
}

export interface PreparedOperation {
  readonly version: 1;
  readonly ownerRef: string;
  readonly operationId: string;
  readonly requestDigest: string;
  readonly planned: readonly OperationMember[];
  readonly createdAt: number;
}

export interface OperationReceipt {
  readonly version: 1;
  readonly ownerRef: string;
  readonly operationId: string;
  readonly requestDigest: string;
  readonly admissionId: string;
  readonly members: readonly OperationMember[];
  readonly committedAt: number;
}

export type OperationLookup =
  | { readonly state: 'prepared'; readonly prepared: PreparedOperation }
  | { readonly state: 'committed'; readonly receipt: OperationReceipt };

export type OperationErrorCode = 'OPERATION_CONFLICT' | 'CORRUPT_OPERATION' | 'OPERATION_NOT_PREPARED';

export class OperationError extends Error {
  readonly code: OperationErrorCode;

  constructor(code: OperationErrorCode, message: string) {
    super(message);
    this.name = 'OperationError';
    this.code = code;
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function assertSafe(value: string, what: string): void {
  if (!SAFE_ID.test(value) || value.includes('..')) throw new OperationError('CORRUPT_OPERATION', `unsafe ${what}: ${JSON.stringify(value)}`);
}

function assertDigest(value: string, what: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) throw new OperationError('CORRUPT_OPERATION', `${what} must be a non-empty bounded string`);
}

function parseMembers(value: unknown, what: string): OperationMember[] {
  if (!Array.isArray(value) || value.length > 4) throw new OperationError('CORRUPT_OPERATION', `${what} must be an array of at most 4 members`);
  return value.map((item, position) => {
    const member = item as Partial<OperationMember> | null;
    if (typeof member !== 'object' || member === null) throw new OperationError('CORRUPT_OPERATION', `${what}[${position}] must be an object`);
    if (member.index !== position) throw new OperationError('CORRUPT_OPERATION', `${what} indexes must be sequential from 0`);
    if (typeof member.runId !== 'string' || typeof member.attemptId !== 'string') throw new OperationError('CORRUPT_OPERATION', `${what}[${position}] ref is invalid`);
    assertSafe(member.runId, 'runId');
    assertSafe(member.attemptId, 'attemptId');
    return { index: position, runId: member.runId, attemptId: member.attemptId };
  });
}

function sameMembers(left: readonly OperationMember[], right: readonly OperationMember[]): boolean {
  return left.length === right.length && left.every((member, index) => member.index === right[index]?.index && member.runId === right[index]?.runId && member.attemptId === right[index]?.attemptId);
}

export class OperationStore {
  readonly root: string;

  constructor(agentDir: string) {
    this.root = new RuntimePaths(agentDir, 'v2').operationsRoot;
  }

  private ownerHash(ownerRef: string): string {
    assertSafe(ownerRef, 'ownerRef');
    return createHash('sha256').update(ownerRef).digest('hex');
  }

  preparedPath(ownerRef: string, operationId: string): string {
    assertSafe(operationId, 'operationId');
    return path.join(this.root, 'prepared', this.ownerHash(ownerRef), `${operationId}.json`);
  }

  receiptPath(ownerRef: string, operationId: string): string {
    assertSafe(operationId, 'operationId');
    return path.join(this.root, 'receipts', this.ownerHash(ownerRef), `${operationId}.json`);
  }

  get(ownerRef: string, operationId: string): OperationLookup | undefined {
    const prepared = this.readPrepared(this.preparedPath(ownerRef, operationId), ownerRef, operationId);
    const receipt = this.readReceipt(this.receiptPath(ownerRef, operationId), ownerRef, operationId);
    if (prepared !== undefined && receipt !== undefined) {
      if (prepared.requestDigest !== receipt.requestDigest || !sameMembers(prepared.planned, receipt.members)) {
        throw new OperationError('CORRUPT_OPERATION', `prepared/receipt disagree for ${operationId}`);
      }
    }
    if (receipt !== undefined) return { state: 'committed', receipt };
    if (prepared !== undefined) return { state: 'prepared', prepared };
    return undefined;
  }

  prepare(input: { ownerRef: string; operationId: string; requestDigest: string; planned: readonly OperationMember[] }): PreparedOperation {
    assertSafe(input.ownerRef, 'ownerRef');
    assertSafe(input.operationId, 'operationId');
    assertDigest(input.requestDigest, 'requestDigest');
    const planned = parseMembers(input.planned, 'planned');
    if (existsSync(this.receiptPath(input.ownerRef, input.operationId))) {
      throw new OperationError('OPERATION_CONFLICT', `operation ${input.operationId} is already committed`);
    }
    const file = this.preparedPath(input.ownerRef, input.operationId);
    const record: PreparedOperation = {
      version: 1,
      ownerRef: input.ownerRef,
      operationId: input.operationId,
      requestDigest: input.requestDigest,
      planned,
      createdAt: Date.now(),
    };
    ensurePrivateDir(path.dirname(file));
    if (writeOnceFile(file, `${JSON.stringify(record, null, 2)}\n`)) return record;
    const existing = this.readPrepared(file, input.ownerRef, input.operationId);
    if (existing === undefined) throw new OperationError('CORRUPT_OPERATION', `prepared operation exists but is unreadable: ${input.operationId}`);
    if (existing.requestDigest !== input.requestDigest || !sameMembers(existing.planned, planned)) {
      throw new OperationError('OPERATION_CONFLICT', `operation ${input.operationId} was prepared with a different request`);
    }
    return existing;
  }

  commit(input: { ownerRef: string; operationId: string; requestDigest: string; admissionId: string; members: readonly OperationMember[] }): OperationReceipt {
    assertSafe(input.ownerRef, 'ownerRef');
    assertSafe(input.operationId, 'operationId');
    assertSafe(input.admissionId, 'admissionId');
    assertDigest(input.requestDigest, 'requestDigest');
    const members = parseMembers(input.members, 'members');
    if (members.length === 0) throw new OperationError('CORRUPT_OPERATION', 'receipt members must not be empty');
    const prepared = this.readPrepared(this.preparedPath(input.ownerRef, input.operationId), input.ownerRef, input.operationId);
    if (prepared === undefined) throw new OperationError('OPERATION_NOT_PREPARED', `operation ${input.operationId} has no prepared intent`);
    if (prepared.requestDigest !== input.requestDigest || !sameMembers(prepared.planned, members)) {
      throw new OperationError('OPERATION_CONFLICT', `operation ${input.operationId} differs from its prepared intent`);
    }
    const file = this.receiptPath(input.ownerRef, input.operationId);
    const record: OperationReceipt = {
      version: 1,
      ownerRef: input.ownerRef,
      operationId: input.operationId,
      requestDigest: input.requestDigest,
      admissionId: input.admissionId,
      members,
      committedAt: Date.now(),
    };
    ensurePrivateDir(path.dirname(file));
    if (writeOnceFile(file, `${JSON.stringify(record, null, 2)}\n`)) return record;
    const existing = this.readReceipt(file, input.ownerRef, input.operationId);
    if (existing === undefined) throw new OperationError('CORRUPT_OPERATION', `receipt exists but is unreadable: ${input.operationId}`);
    if (existing.requestDigest !== input.requestDigest || existing.admissionId !== input.admissionId || !sameMembers(existing.members, members)) {
      throw new OperationError('OPERATION_CONFLICT', `operation ${input.operationId} already has a different receipt`);
    }
    return existing;
  }

  private readPrepared(file: string, ownerRef: string, operationId: string): PreparedOperation | undefined {
    if (!existsSync(file)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new OperationError('CORRUPT_OPERATION', `prepared operation is not valid JSON: ${file}`);
    }
    const value = parsed as Partial<PreparedOperation> | null;
    if (typeof value !== 'object' || value === null) throw new OperationError('CORRUPT_OPERATION', 'prepared operation must be an object');
    if (value.version !== 1 || value.ownerRef !== ownerRef || value.operationId !== operationId) throw new OperationError('CORRUPT_OPERATION', 'prepared operation identity mismatch');
    assertDigest(String(value.requestDigest), 'requestDigest');
    if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) throw new OperationError('CORRUPT_OPERATION', 'prepared createdAt is invalid');
    return {
      version: 1,
      ownerRef,
      operationId,
      requestDigest: String(value.requestDigest),
      planned: parseMembers(value.planned, 'planned'),
      createdAt: value.createdAt,
    };
  }

  private readReceipt(file: string, ownerRef: string, operationId: string): OperationReceipt | undefined {
    if (!existsSync(file)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new OperationError('CORRUPT_OPERATION', `operation receipt is not valid JSON: ${file}`);
    }
    const value = parsed as Partial<OperationReceipt> | null;
    if (typeof value !== 'object' || value === null) throw new OperationError('CORRUPT_OPERATION', 'operation receipt must be an object');
    if (value.version !== 1 || value.ownerRef !== ownerRef || value.operationId !== operationId) throw new OperationError('CORRUPT_OPERATION', 'operation receipt identity mismatch');
    assertDigest(String(value.requestDigest), 'requestDigest');
    if (typeof value.admissionId !== 'string') throw new OperationError('CORRUPT_OPERATION', 'operation receipt admissionId is missing');
    assertSafe(value.admissionId, 'admissionId');
    if (typeof value.committedAt !== 'number' || !Number.isFinite(value.committedAt)) throw new OperationError('CORRUPT_OPERATION', 'operation receipt committedAt is invalid');
    return {
      version: 1,
      ownerRef,
      operationId,
      requestDigest: String(value.requestDigest),
      admissionId: value.admissionId,
      members: parseMembers(value.members, 'members'),
      committedAt: value.committedAt,
    };
  }
}
