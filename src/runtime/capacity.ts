import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicWriteFile, ensurePrivateDir } from '../storage/atomic.ts';
import { isAlive, processStart } from './process-tree.ts';
import { RuntimeLockError, withRuntimeLock, withRuntimeLockAsync } from './lock.ts';

/** reserve() 抛错分类：仅短暂的跨进程锁竞争可重试，其余按容量故障显式失败。 */
export function classifyCapacityReserveFailure(error: unknown): 'retry-lock' | 'fail' {
  return error instanceof RuntimeLockError && error.code === 'LOCK_HELD' ? 'retry-lock' : 'fail';
}

export interface AttemptRef {
  runId: string;
  attemptId: string;
}

export type SlotState = 'reserved' | 'claimed' | 'unknown';

export interface ReservationRecord {
  version: 1;
  ref: AttemptRef;
  token: string;
  slot: number;
  state: SlotState;
  /** 绑定进程：inline 为父 Pi，detached 为 runner */
  pid: number;
  start: string | null;
  createdAt: number;
  updatedAt: number;
  reason?: string;
}

export interface Reservation extends ReservationRecord {
  /** 释放/认领必须原样带回 */
  readonly token: string;
}

export interface ReservationOptions {
  /** 由调用方注入的额外证据（launch intent / claim），用于判断 reserved 是否可安全回收。 */
  hasLaunchEvidence?: (ref: AttemptRef) => boolean;
  /** unknown 槽在 owner 死亡、run 已终态且无 launch 证据时的回收集合宽限。 */
  unknownGraceMs?: number;
}

/**
 * 全局执行槽（容量）。slot 文件是容量的唯一事实：
 * - 每个槽按 `ref + token` 绑定，释放必须匹配 token
 * - `reserved` 但父进程已死且没有任何 launch 证据 → 可回收（从未执行）
 * - `claimed`/`unknown` 一律保留（需要进程树/清理证据，交由对账与离线 CLI）
 */
export class GlobalCapacity {
  readonly dir: string;
  readonly max: number;
  private readonly agentDir: string;

  constructor(agentDir: string, max: number) {
    this.agentDir = agentDir;
    this.dir = path.join(agentDir, 'subagents', 'runtime', 'capacity');
    this.max = max;
  }

  /** 同步占槽（需在 runtime lock 内调用；本方法自己加锁）。 */
  reserve(ref: AttemptRef, options: ReservationOptions = {}): Reservation | undefined {
    return withRuntimeLock(this.agentDir, () => this.reserveLocked(ref, options));
  }

  /** 异步入口：锁外有界退避，锁仍不可用则 RUNTIME_BUSY。 */
  async reserveAsync(ref: AttemptRef, options: ReservationOptions & { signal?: AbortSignal } = {}): Promise<Reservation | undefined> {
    return withRuntimeLockAsync(this.agentDir, () => this.reserveLocked(ref, options), { signal: options.signal });
  }

  /** runner/inline 启动后把 reserved 绑定到真实执行进程。token 必须匹配。 */
  claim(ref: AttemptRef, token: string, executor: { pid: number; start: string | null }): boolean {
    return withRuntimeLock(this.agentDir, () => this.claimLocked(ref, token, executor));
  }

  /** 启动竞争时使用：锁外有界退避，避免另一个 runner 短暂持有运行时锁导致整个执行失败。 */
  async claimAsync(
    ref: AttemptRef,
    token: string,
    executor: { pid: number; start: string | null },
    options: { signal?: AbortSignal; budgetMs?: number } = {},
  ): Promise<boolean> {
    return withRuntimeLockAsync(this.agentDir, () => this.claimLocked(ref, token, executor), options);
  }

  private claimLocked(ref: AttemptRef, token: string, executor: { pid: number; start: string | null }): boolean {
    const record = this.findLocked(ref);
    if (record === undefined || record.token !== token) return false;
    record.state = 'claimed';
    record.pid = executor.pid;
    record.start = executor.start;
    record.updatedAt = Date.now();
    this.write(record);
    return true;
  }

  /** 启动栅栏：ref+token 必须匹配，且槽不得是 unknown。 */
  verify(ref: AttemptRef, token: string): boolean {
    return withRuntimeLock(this.agentDir, () => {
      const record = this.findLocked(ref);
      return record !== undefined && record.token === token && record.state !== 'unknown';
    });
  }

  /** 标记证据不足（保留槽与工作区使用预留）。 */
  markUnknown(ref: AttemptRef, token: string, reason: string): boolean {
    return withRuntimeLock(this.agentDir, () => {
      const record = this.findLocked(ref);
      if (record === undefined || record.token !== token) return false;
      record.state = 'unknown';
      record.reason = reason;
      record.updatedAt = Date.now();
      this.write(record);
      return true;
    });
  }

  /** 只在 token 匹配时释放；不匹配说明槽已被新占用，拒绝删除。 */
  release(ref: AttemptRef, token: string): boolean {
    return withRuntimeLock(this.agentDir, () => {
      const record = this.findLocked(ref);
      if (record === undefined || record.token !== token) return false;
      unlinkSync(this.slotPath(record.slot));
      return true;
    });
  }

  /** 异步释放：锁竞争时有界重试（供服务终态路径使用）。 */
  async releaseAsync(ref: AttemptRef, token: string, options: { signal?: AbortSignal; budgetMs?: number } = {}): Promise<boolean> {
    return withRuntimeLockAsync(this.agentDir, () => {
      const record = this.findLocked(ref);
      if (record === undefined || record.token !== token) return false;
      unlinkSync(this.slotPath(record.slot));
      return true;
    }, options);
  }

  async markUnknownAsync(ref: AttemptRef, token: string, reason: string, options: { signal?: AbortSignal; budgetMs?: number } = {}): Promise<boolean> {
    return withRuntimeLockAsync(this.agentDir, () => {
      const record = this.findLocked(ref);
      if (record === undefined || record.token !== token) return false;
      record.state = 'unknown';
      record.reason = reason;
      record.updatedAt = Date.now();
      this.write(record);
      return true;
    }, options);
  }

  get(ref: AttemptRef): ReservationRecord | undefined {
    for (const record of this.list()) {
      if (record.ref.runId === ref.runId && record.ref.attemptId === ref.attemptId) return record;
    }
    return undefined;
  }

  list(): ReservationRecord[] {
    const found: ReservationRecord[] = [];
    let names: string[];
    try {
      names = readdirSync(this.dir).sort();
    } catch {
      return found;
    }
    for (const name of names) {
      if (!/^slot-\d+\.json$/u.test(name)) continue;
      try {
        const parsed = JSON.parse(readFileSync(path.join(this.dir, name), 'utf8')) as ReservationRecord;
        if (parsed.version !== 1 || typeof parsed.slot !== 'number' || typeof parsed.token !== 'string') continue;
        found.push(parsed);
      } catch {
        // 损坏槽由 doctor/离线 CLI 处理；读取方不擅自删除
      }
    }
    return found;
  }

  activeCount(): number {
    return this.list().filter((record) => record.state !== 'unknown').length;
  }

  private reserveLocked(ref: AttemptRef, options: ReservationOptions): Reservation | undefined {
    const occupied = this.occupancy();
    for (let slot = 0; slot < this.max; slot += 1) {
      const existing = occupied.get(slot);
      // 文件存在即占位：损坏/不可读的槽不能被当成空闲覆盖（可能有活跃执行者与清理证据）。
      if (existing === null) continue;
      if (existing === undefined) {
        return this.writeReservation(slot, ref, 'reserved');
      }
      if (!this.isReclaimableLocked(existing, options)) continue;
      unlinkSync(this.slotPath(slot));
      return this.writeReservation(slot, ref, 'reserved');
    }
    return undefined;
  }

  /** slot 编号 → 记录；`null` 表示文件存在但不可验证（占用且不可回收）。 */
  private occupancy(): Map<number, ReservationRecord | null> {
    // 按文件名建立占用：记录内部 slot 必须与文件名一致，否则视为不可验证占用。
    const map = new Map<number, ReservationRecord | null>();
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return map;
    }
    for (const name of names) {
      const match = /^slot-(\d+)\.json$/u.exec(name);
      if (match === null) continue;
      const slot = Number(match[1]);
      try {
        const parsed = JSON.parse(readFileSync(this.slotPath(slot), 'utf8')) as ReservationRecord;
        const valid = parsed.version === 1 && typeof parsed.token === 'string' && parsed.slot === slot;
        map.set(slot, valid ? parsed : null);
      } catch {
        map.set(slot, null);
      }
    }
    return map;
  }

  /** 供 repair 规划使用的只读占用视图（编号 → 记录/不可验证）。 */
  occupancyForRepair(): ReadonlyMap<number, ReservationRecord | null> {
    return this.occupancy();
  }

  /** 诊断：损坏/不可验证的槽（doctor 与离线 CLI 应报告，不得自动删除）。 */
  diagnostics(): string[] {
    const problems: string[] = [];
    for (const [slot, record] of this.occupancy()) {
      if (record === null) problems.push(`slot-${slot}.json is unreadable or invalid; treated as occupied`);
    }
    return problems;
  }

  /** 只回收"确证从未执行"的 reserved：owner 已死且没有 launch/claim 证据。 */
  private isReclaimableLocked(record: ReservationRecord, options: ReservationOptions): boolean {
    if (record.state === 'unknown') {
      const age = Date.now() - Math.max(record.updatedAt, record.createdAt);
      if (age < (options.unknownGraceMs ?? 60_000)) return false;
      if (isAlive(record.pid)) return false;
      if (this.defaultHasLaunchEvidence(record.ref)) return false;
      return this.defaultRunTerminal(record.ref);
    }
    if (record.state !== 'reserved') return false;
    if (record.pid === process.pid) return false;
    const alive = isAlive(record.pid);
    const currentStart = alive ? processStart(record.pid) : null;
    const sameIdentity = alive && (record.start === null || currentStart === null || currentStart === record.start);
    if (sameIdentity) return false;
    if (options.hasLaunchEvidence?.(record.ref) === true) return false;
    if (this.defaultHasLaunchEvidence(record.ref)) return false;
    return true;
  }

  private defaultHasLaunchEvidence(ref: AttemptRef): boolean {
    const base = path.join(this.agentDir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId);
    return existsSync(path.join(base, 'launch', 'launch.json')) || existsSync(path.join(base, 'launch', 'claim.json'));
  }

  private defaultRunTerminal(ref: AttemptRef): boolean {
    const file = path.join(this.agentDir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId, 'run.json');
    if (!existsSync(file)) return false;
    try {
      const record = JSON.parse(readFileSync(file, 'utf8')) as { state?: unknown };
      return record.state === 'succeeded' || record.state === 'failed'
        || record.state === 'cancelled' || record.state === 'interrupted';
    } catch {
      return false;
    }
  }

  private writeReservation(slot: number, ref: AttemptRef, state: SlotState): Reservation {
    const now = Date.now();
    const record: ReservationRecord = {
      version: 1,
      ref,
      token: randomUUID(),
      slot,
      state,
      pid: process.pid,
      start: processStart(process.pid),
      createdAt: now,
      updatedAt: now,
    };
    this.write(record);
    return record;
  }

  private write(record: ReservationRecord): void {
    ensurePrivateDir(this.dir);
    atomicWriteFile(this.slotPath(record.slot), JSON.stringify(record, null, 2));
  }

  private findLocked(ref: AttemptRef): ReservationRecord | undefined {
    for (const record of this.list()) {
      if (record.ref.runId === ref.runId && record.ref.attemptId === ref.attemptId) return record;
    }
    return undefined;
  }

  private slotPath(slot: number): string {
    return path.join(this.dir, `slot-${slot}.json`);
  }
}
