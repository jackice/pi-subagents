import { existsSync, readdirSync, readFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { RuntimePaths } from './paths.ts';
import { applyRepair, planRepair, RepairError, type RepairOptions, type RepairPlan } from './repair.ts';
import { ControlStore, type ControlRecord } from '../storage/control-store.ts';
import { OperationStore } from '../storage/operation-store.ts';
import { atomicWriteFile, ensurePrivateDir } from '../storage/atomic.ts';

export type ControlRecoveryAction = 'keep' | 'settle-unknown' | 'block';

export interface ControlRecoveryPlan {
  readonly file: string;
  readonly ownerRef: string;
  readonly commandId: string;
  readonly state: string;
  readonly action: ControlRecoveryAction;
  readonly reason: string;
}

export interface RuntimeRecoveryPlan {
  readonly repair: RepairPlan;
  readonly controls: readonly ControlRecoveryPlan[];
  readonly orphanPrepared: readonly { readonly ownerRef: string; readonly operationId: string; readonly file: string }[];
  readonly activeWorkspaceClaims: number;
  readonly blockers: readonly string[];
}

export interface RuntimeRecoveryResult {
  readonly plan: RuntimeRecoveryPlan;
  readonly backupDir?: string;
  readonly settledControls: readonly string[];
  readonly releasedSlots: readonly string[];
}

export class RuntimeRecoveryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RuntimeRecoveryError';
    this.code = code;
  }
}

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) return [];
      if (entry.isDirectory()) return listFiles(full);
      return entry.isFile() ? [full] : [];
    });
  } catch {
    return [];
  }
}

function readRecord(file: string): ControlRecord | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ControlRecord;
  } catch {
    return undefined;
  }
}

/** 只读规划：claim/control/operation 的跨进程离线恢复。 */
export function planRuntimeRecovery(agentDir: string, options: {
  isTargetAlive?: (record: ControlRecord) => boolean;
  maxSlots?: number;
  cleanupConfirmed?: RepairOptions['cleanupConfirmed'];
  hasLaunchEvidence?: RepairOptions['hasLaunchEvidence'];
} = {}): RuntimeRecoveryPlan {
  const paths = new RuntimePaths(agentDir, 'v2');
  const store = new ControlStore(agentDir);
  const repair = planRepair(agentDir, {
    ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }),
    ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }),
    ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }),
  });
  const blockers = [...repair.blockers];
  const controls: ControlRecoveryPlan[] = [];
  for (const file of listFiles(paths.controlRoot)) {
    if (!file.endsWith('.json')) continue;
    const raw = readRecord(file);
    if (raw === undefined || raw.ownerRef === undefined || raw.commandId === undefined) {
      controls.push({ file, ownerRef: raw?.ownerRef ?? '?', commandId: raw?.commandId ?? '?', state: 'corrupt', action: 'block', reason: 'CONTROL_UNREADABLE' });
      blockers.push(`CONTROL_UNREADABLE:${file}`);
      continue;
    }
    let record: ControlRecord | undefined;
    try {
      record = store.get(raw.ownerRef, raw.commandId);
    } catch {
      record = undefined;
    }
    if (record === undefined) {
      controls.push({ file, ownerRef: raw.ownerRef, commandId: raw.commandId, state: 'corrupt', action: 'block', reason: 'CONTROL_INVALID' });
      blockers.push(`CONTROL_INVALID:${raw.commandId}`);
      continue;
    }
    if (record.state !== 'accepted') {
      controls.push({ file, ownerRef: record.ownerRef, commandId: record.commandId, state: record.state, action: 'keep', reason: 'CONTROL_TERMINAL' });
      continue;
    }
    if (options.isTargetAlive === undefined) {
      controls.push({ file, ownerRef: record.ownerRef, commandId: record.commandId, state: record.state, action: 'block', reason: 'CONTROL_TARGET_UNVERIFIED' });
      blockers.push(`CONTROL_TARGET_UNVERIFIED:${record.commandId}`);
      continue;
    }
    if (options.isTargetAlive(record)) {
      controls.push({ file, ownerRef: record.ownerRef, commandId: record.commandId, state: record.state, action: 'block', reason: 'CONTROL_TARGET_ALIVE' });
      blockers.push(`CONTROL_TARGET_ALIVE:${record.commandId}`);
      continue;
    }
    controls.push({ file, ownerRef: record.ownerRef, commandId: record.commandId, state: record.state, action: 'settle-unknown', reason: 'CONTROL_ORPHANED' });
  }
  const operations = new OperationStore(agentDir);
  const preparedRoot = path.join(paths.operationsRoot, 'prepared');
  const orphanPrepared: Array<{ ownerRef: string; operationId: string; file: string }> = [];
  for (const file of listFiles(preparedRoot)) {
    if (!file.endsWith('.json')) continue;
    let parsed: { ownerRef?: string; operationId?: string } | undefined;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')) as { ownerRef?: string; operationId?: string }; } catch { /* corrupt */ }
    if (parsed?.ownerRef === undefined || parsed?.operationId === undefined) {
      blockers.push(`PREPARED_OPERATION_UNREADABLE:${file}`);
      continue;
    }
    if (!existsSync(operations.receiptPath(parsed.ownerRef, parsed.operationId))) orphanPrepared.push({ ownerRef: parsed.ownerRef, operationId: parsed.operationId, file });
  }
  let activeWorkspaceClaims = 0;
  for (const file of listFiles(paths.claimsRoot)) {
    if (!file.endsWith('.json')) continue;
    try {
      const claim = JSON.parse(readFileSync(file, 'utf8')) as { state?: unknown };
      if (claim.state === 'active') activeWorkspaceClaims += 1;
    } catch {
      blockers.push(`WORKSPACE_CLAIM_UNREADABLE:${file}`);
    }
  }
  if (activeWorkspaceClaims > 0) blockers.push(`WORKSPACE_CLAIMS_PRESENT:${activeWorkspaceClaims}`);
  return { repair, controls, orphanPrepared, activeWorkspaceClaims, blockers: [...new Set(blockers)] };
}

/** 应用离线恢复：仅在有明确回调证明目标已结束时 settle-unknown；其余保持原样。 */
export function applyRuntimeRecovery(agentDir: string, options: {
  offlineConfirm: boolean;
  isTargetAlive?: (record: ControlRecord) => boolean;
  maxSlots?: number;
  cleanupConfirmed?: RepairOptions['cleanupConfirmed'];
  hasLaunchEvidence?: RepairOptions['hasLaunchEvidence'];
  forceUnknownLock?: boolean;
}): RuntimeRecoveryResult {
  if (options.offlineConfirm !== true) throw new RuntimeRecoveryError('OFFLINE_CONFIRM_REQUIRED', 'runtime recovery requires explicit offline confirmation');
  const plan = planRuntimeRecovery(agentDir, {
    ...(options.isTargetAlive === undefined ? {} : { isTargetAlive: options.isTargetAlive }),
    ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }),
    ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }),
    ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }),
  });
  let backupDir: string | undefined;
  let releasedSlots: string[] = [];
  try {
    const repaired = applyRepair(agentDir, {
      offlineConfirm: true,
      ...(options.forceUnknownLock === undefined ? {} : { forceUnknownLock: options.forceUnknownLock }),
      ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }),
      ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }),
      ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }),
    });
    backupDir = repaired.backupDir;
    releasedSlots = repaired.releasedSlots;
  } catch (error) {
    if (error instanceof RepairError && error.code === 'LIVE_WRITER') {
      return { plan, settledControls: [], releasedSlots: [] };
    }
    throw error;
  }
  const store = new ControlStore(agentDir);
  const settledControls: string[] = [];
  ensurePrivateDir(backupDir);
  for (const control of plan.controls) {
    if (control.action !== 'settle-unknown') continue;
    copyFileSync(control.file, path.join(backupDir, `control-${control.commandId}.json`));
    const updated = store.settle({ ownerRef: control.ownerRef, commandId: control.commandId, state: 'unknown', reason: 'offline-recovery: target process is gone' });
    settledControls.push(`${updated.commandId}:unknown`);
  }
  const receipt = {
    version: 1,
    settledControls,
    orphanPrepared: plan.orphanPrepared.map((item) => `${item.ownerRef}/${item.operationId}`),
    blockers: plan.blockers,
    recoveredAt: Date.now(),
  };
  atomicWriteFile(path.join(backupDir, 'runtime-recovery.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  return { plan: planRuntimeRecovery(agentDir, {
    ...(options.isTargetAlive === undefined ? {} : { isTargetAlive: options.isTargetAlive }),
    ...(options.maxSlots === undefined ? {} : { maxSlots: options.maxSlots }),
    ...(options.cleanupConfirmed === undefined ? {} : { cleanupConfirmed: options.cleanupConfirmed }),
    ...(options.hasLaunchEvidence === undefined ? {} : { hasLaunchEvidence: options.hasLaunchEvidence }),
  }), backupDir, settledControls, releasedSlots };
}
