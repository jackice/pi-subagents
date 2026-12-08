import { copyFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from '../storage/atomic.ts';
import { GlobalCapacity, type ReservationRecord } from './capacity.ts';
import { isAlive, processStart } from './process-tree.ts';
import { readRuntimeLock, runtimeLockPath, type RuntimeLockRecord } from './lock.ts';

export class RepairError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'RepairError';
    this.code = code;
  }
}

export type SlotAction = 'keep' | 'release-unstarted' | 'release-clean' | 'keep-unknown' | 'keep-live';

export interface SlotPlan {
  file: string;
  record?: ReservationRecord | undefined;
  action: SlotAction;
  reason: string;
}

export interface LockPlan {
  path: string;
  exists: boolean;
  readable: boolean;
  stale: boolean;
  reason: string;
  record?: RuntimeLockRecord | undefined;
}

export interface RepairPlan {
  agentDir: string;
  lock: LockPlan;
  slots: SlotPlan[];
  /** 必须由用户在离线窗口确认/处理的事项 */
  blockers: string[];
  remainingUnknown: string[];
}

export interface RepairOptions {
  /** 注入"是否存在 launch/claim 证据"，默认按 runs/<runId>/attempts/<attemptId>/launch 判断。 */
  hasLaunchEvidence?: (ref: { runId: string; attemptId: string }) => boolean;
  now?: () => number;
  maxSlots?: number;
  /** 显式清理证据：仅在证明副作用已收尾时允许释放 claimed/unknown 槽。 */
  cleanupConfirmed?: (ref: { runId: string; attemptId: string }) => boolean;
}

export interface RepairApplyResult {
  backupDir: string;
  removedLock: boolean;
  releasedSlots: string[];
  plan: RepairPlan;
}

/**
 * 只读规划：不写任何文件。锁与槽的死亡判据彼此独立：
 * - 锁：owner 进程确证已死（或 PID 复用且 start 不同）→ 可离线移除
 * - 槽：仅 `reserved` 且无 launch/claim 证据可释放；`claimed`/`unknown` 保留
 */
export function planRepair(agentDir: string, options: RepairOptions = {}): RepairPlan {
  const lockPath = runtimeLockPath(agentDir);
  const lockState = readRuntimeLock(agentDir);
  const lock: LockPlan = { path: lockPath, exists: existsSync(lockPath), readable: lockState?.record !== undefined, stale: false, reason: '' };
  if (lock.exists) {
    const record = lockState?.record;
    if (record === undefined) {
      lock.reason = 'lock exists but its identity is unreadable; offline confirmation with force is required';
    } else {
      lock.record = record;
      const alive = isAlive(record.pid);
      const currentStart = alive ? processStart(record.pid) : null;
      const sameIdentity = alive && (record.start === null || currentStart === null || currentStart === record.start);
      lock.stale = !sameIdentity;
      lock.reason = sameIdentity ? 'lock owner is alive' : alive ? 'lock pid was reused by another process (start differs)' : 'lock owner process is gone';
    }
  }
  const capacity = new GlobalCapacity(agentDir, options.maxSlots ?? 2);
  const hasEvidence = options.hasLaunchEvidence ?? ((ref: { runId: string; attemptId: string }) => {
    const base = path.join(agentDir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId);
    return existsSync(path.join(base, 'launch', 'launch.json')) || existsSync(path.join(base, 'launch', 'claim.json'));
  });
  const slots: SlotPlan[] = [];
  for (const [slotIndex, record] of capacity.occupancyForRepair()) {
    if (record === null) {
      slots.push({ file: path.join(capacity.dir, `slot-${slotIndex}.json`), action: 'keep-unknown', reason: 'slot record is unreadable or invalid; manual offline verification required' });
    }
  }
  for (const record of capacity.list()) {
    const file = path.join(capacity.dir, `slot-${record.slot}.json`);
    if (record.state === 'reserved') {
      const alive = isAlive(record.pid);
      const currentStart = alive ? processStart(record.pid) : null;
      const sameIdentity = alive && (record.start === null || currentStart === null || currentStart === record.start);
      if (sameIdentity) {
        slots.push({ file, record, action: 'keep-live', reason: 'reservation owner is alive' });
      } else if (options.cleanupConfirmed?.(record.ref) === true) {
        slots.push({ file, record, action: 'release-clean', reason: 'reserved with confirmed cleanup evidence' });
      } else if (hasEvidence(record.ref)) {
        slots.push({ file, record, action: 'keep-unknown', reason: 'launch/claim evidence exists; executor state must be verified' });
      } else {
        slots.push({ file, record, action: 'release-unstarted', reason: 'reserved, no launch evidence, owner is gone' });
      }
      continue;
    }
    if (record.state === 'claimed') {
      const alive = isAlive(record.pid);
      const currentStart = alive ? processStart(record.pid) : null;
      const sameIdentity = alive && (record.start === null || currentStart === null || currentStart === record.start);
      if (sameIdentity) slots.push({ file, record, action: 'keep-live', reason: 'executor is alive' });
      else if (options.cleanupConfirmed?.(record.ref) === true) slots.push({ file, record, action: 'release-clean', reason: 'executor is gone with confirmed cleanup evidence' });
      else slots.push({ file, record, action: 'keep-unknown', reason: 'executor is gone; cleanup evidence required before release' });
      continue;
    }
    if (options.cleanupConfirmed?.(record.ref) === true) {
      slots.push({ file, record, action: 'release-clean', reason: 'unknown slot with confirmed cleanup evidence' });
      continue;
    }
    slots.push({ file, record, action: 'keep-unknown', reason: record.reason ?? 'unknown cleanup evidence' });
  }
  const blockers: string[] = [];
  if (lock.exists && !lock.stale && lock.readable) blockers.push('LOCK_OWNER_ALIVE');
  if (lock.exists && !lock.readable) blockers.push('LOCK_IDENTITY_UNREADABLE');
  if (slots.some((slot) => slot.action === 'keep-live')) blockers.push('LIVE_EXECUTOR');
  return {
    agentDir,
    lock,
    slots,
    blockers,
    remainingUnknown: slots.filter((slot) => slot.action === 'keep-unknown').map((slot) => `${slot.record?.ref.runId ?? '?'}/${slot.record?.ref.attemptId ?? '?'}`),
  };
}

/**
 * 应用离线维修。前提：
 * - 调用方已确认所有 Pi/Runner 已停止（`--offline-confirm`）
 * - 不存在存活 writer/executor（否则拒绝，不猜测）
 * 先备份原件，再按计划移除锁/释放可证明未执行的槽；其他一律保留并报告。
 */
export function applyRepair(agentDir: string, options: { offlineConfirm: boolean; forceUnknownLock?: boolean; hasLaunchEvidence?: RepairOptions['hasLaunchEvidence']; cleanupConfirmed?: RepairOptions['cleanupConfirmed']; maxSlots?: number }): RepairApplyResult {
  if (options.offlineConfirm !== true) {
    throw new RepairError('apply requires explicit offline confirmation (--offline-confirm)', 'OFFLINE_CONFIRM_REQUIRED');
  }
  const plan = planRepair(agentDir, { ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }), ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }), ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }) });
  const liveWriter = plan.blockers.includes('LOCK_OWNER_ALIVE') || plan.blockers.includes('LIVE_EXECUTOR');
  if (liveWriter) throw new RepairError(`refusing to repair while a live writer/executor exists: ${plan.blockers.join(',')}`, 'LIVE_WRITER');
  if (plan.blockers.includes('LOCK_IDENTITY_UNREADABLE') && options.forceUnknownLock !== true) {
    throw new RepairError('lock identity is unreadable; pass --force-unknown-lock after verifying the offline window', 'LOCK_IDENTITY_UNREADABLE');
  }

  const backupDir = path.join(agentDir, 'subagents', 'quarantine', `repair-${Date.now()}`);
  ensurePrivateDir(backupDir);
  const lockPath = runtimeLockPath(agentDir);
  if (existsSync(lockPath)) copyFileSync(lockPath, path.join(backupDir, 'transaction.lock'));
  const capacity = new GlobalCapacity(agentDir, options.maxSlots ?? 2);
  for (const name of safeReaddir(capacity.dir)) {
    if (/^slot-\d+\.json$/u.test(name)) copyFileSync(path.join(capacity.dir, name), path.join(backupDir, name));
  }
  const admissions = path.join(agentDir, 'subagents', 'runtime', 'admissions');
  for (const name of safeReaddir(admissions)) {
    if (name.endsWith('.json')) copyFileSync(path.join(admissions, name), path.join(backupDir, `admission-${name}`));
  }

  let removedLock = false;
  if ((plan.lock.exists && plan.lock.stale) || (plan.lock.exists && !plan.lock.readable && options.forceUnknownLock === true)) {
    unlinkSync(lockPath);
    removedLock = true;
  }
  const releasedSlots: string[] = [];
  for (const slot of plan.slots) {
    if ((slot.action !== 'release-unstarted' && slot.action !== 'release-clean') || slot.record === undefined) continue;
    if (capacity.release(slot.record.ref, slot.record.token)) releasedSlots.push(`${slot.record.ref.runId}/${slot.record.ref.attemptId}`);
  }
  return { backupDir, removedLock, releasedSlots, plan: planRepair(agentDir, { ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }), ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }), ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }) }) };
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}
