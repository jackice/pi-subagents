import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { RuntimePaths } from '../runtime/paths.ts';
import { atomicWriteFile, ensurePrivateDir, writeOnceFile } from './atomic.ts';

/**
 * cancel/steer 的持久命令回执（H1-03）。
 *
 * 先写 accepted 再调用执行层；丢失 ACK 后同一 commandId 只返回原回执，绝不重放控制。
 * 终态（delivered/unknown/rejected）不可改写。
 */
export type ControlState = 'accepted' | 'delivered' | 'unknown' | 'rejected';
export type ControlKind = 'cancel' | 'steer';

export interface ControlTarget {
  readonly runId: string;
  readonly attemptId: string;
}

export interface ControlRecord {
  readonly version: 1;
  readonly ownerRef: string;
  readonly commandId: string;
  readonly kind: ControlKind;
  readonly target: ControlTarget;
  readonly payloadDigest: string;
  readonly state: ControlState;
  readonly reason?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

type ControlInput = Pick<ControlRecord, 'ownerRef' | 'commandId' | 'kind' | 'target' | 'payloadDigest'>;

export type ControlErrorCode = 'CONTROL_CONFLICT' | 'CONTROL_NOT_FOUND' | 'CORRUPT_CONTROL' | 'CONTROL_TERMINAL';

export class ControlError extends Error {
  readonly code: ControlErrorCode;

  constructor(code: ControlErrorCode, message: string) {
    super(message);
    this.name = 'ControlError';
    this.code = code;
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const TERMINAL: readonly ControlState[] = ['delivered', 'unknown', 'rejected'];

function assertSafe(value: string, what: string): void {
  if (!SAFE_ID.test(value) || value.includes('..')) throw new ControlError('CORRUPT_CONTROL', `unsafe ${what}: ${JSON.stringify(value)}`);
}

function sameTarget(left: ControlTarget, right: ControlTarget): boolean {
  return left.runId === right.runId && left.attemptId === right.attemptId;
}

export class ControlStore {
  readonly root: string;

  constructor(agentDir: string) {
    this.root = new RuntimePaths(agentDir, 'v2').controlRoot;
  }

  path(ownerRef: string, commandId: string): string {
    assertSafe(ownerRef, 'ownerRef');
    assertSafe(commandId, 'commandId');
    const owner = createHash('sha256').update(ownerRef).digest('hex');
    return path.join(this.root, owner, `${commandId}.json`);
  }

  begin(input: ControlInput): ControlRecord {
    return this.claim(input).record;
  }

  /** 只有独占写入者可派发；读取 pending 记录不会取得控制权。 */
  claim(input: ControlInput, legacyDigest?: () => string): { record: ControlRecord; created: boolean } {
    assertSafe(input.ownerRef, 'ownerRef');
    assertSafe(input.commandId, 'commandId');
    assertSafe(input.target.runId, 'runId');
    assertSafe(input.target.attemptId, 'attemptId');
    if (input.payloadDigest.length === 0 || input.payloadDigest.length > 256) throw new ControlError('CORRUPT_CONTROL', 'payloadDigest is invalid');
    const file = this.path(input.ownerRef, input.commandId);
    const now = Date.now();
    const record: ControlRecord = {
      version: 1,
      ownerRef: input.ownerRef,
      commandId: input.commandId,
      kind: input.kind,
      target: input.target,
      payloadDigest: input.payloadDigest,
      state: 'accepted',
      createdAt: now,
      updatedAt: now,
    };
    ensurePrivateDir(path.dirname(file));
    let existing = this.get(input.ownerRef, input.commandId);
    if (existing === undefined) {
      if (writeOnceFile(file, `${JSON.stringify(record, null, 2)}\n`)) return { record, created: true };
      existing = this.get(input.ownerRef, input.commandId);
    }
    if (existing === undefined) throw new ControlError('CORRUPT_CONTROL', `control record exists but is unreadable: ${input.commandId}`);
    if (existing.kind !== input.kind || !sameTarget(existing.target, input.target)
      || (existing.payloadDigest !== input.payloadDigest && existing.payloadDigest !== legacyDigest?.())) {
      throw new ControlError('CONTROL_CONFLICT', `command ${input.commandId} was recorded with a different control request`);
    }
    return { record: existing, created: false };
  }

  settle(input: { ownerRef: string; commandId: string; state: ControlState; reason?: string }): ControlRecord {
    const existing = this.get(input.ownerRef, input.commandId);
    if (existing === undefined) throw new ControlError('CONTROL_NOT_FOUND', `control command not found: ${input.commandId}`);
    if (existing.state === input.state && (input.state !== 'accepted' || existing.reason === input.reason)) return existing;
    if (TERMINAL.includes(existing.state)) throw new ControlError('CONTROL_TERMINAL', `control command ${input.commandId} already settled as ${existing.state}`);
    const record: ControlRecord = {
      ...existing,
      state: input.state,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      updatedAt: Date.now(),
    };
    atomicWriteFile(this.path(input.ownerRef, input.commandId), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }

  get(ownerRef: string, commandId: string): ControlRecord | undefined {
    const file = this.path(ownerRef, commandId);
    if (!existsSync(file)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new ControlError('CORRUPT_CONTROL', `control record is not valid JSON: ${file}`);
    }
    const value = parsed as Partial<ControlRecord> | null;
    if (typeof value !== 'object' || value === null) throw new ControlError('CORRUPT_CONTROL', 'control record must be an object');
    if (value.version !== 1 || value.ownerRef !== ownerRef || value.commandId !== commandId) throw new ControlError('CORRUPT_CONTROL', 'control record identity mismatch');
    if (value.kind !== 'cancel' && value.kind !== 'steer') throw new ControlError('CORRUPT_CONTROL', 'control kind is invalid');
    if (typeof value.target !== 'object' || value.target === null || typeof value.target.runId !== 'string' || typeof value.target.attemptId !== 'string') throw new ControlError('CORRUPT_CONTROL', 'control target is invalid');
    if (typeof value.payloadDigest !== 'string' || value.payloadDigest.length === 0) throw new ControlError('CORRUPT_CONTROL', 'control payloadDigest is invalid');
    if (!['accepted', 'delivered', 'unknown', 'rejected'].includes(value.state as string)) throw new ControlError('CORRUPT_CONTROL', 'control state is invalid');
    if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') throw new ControlError('CORRUPT_CONTROL', 'control timestamps are invalid');
    return {
      version: 1,
      ownerRef,
      commandId,
      kind: value.kind,
      target: { runId: value.target.runId, attemptId: value.target.attemptId },
      payloadDigest: value.payloadDigest,
      state: value.state as ControlState,
      ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    };
  }
}
