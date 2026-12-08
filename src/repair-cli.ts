#!/usr/bin/env node
// H1-03a：离线维修入口。不加载 extension host、不需要 Pi、模型、认证或网络。
//
//   pi-subagents-repair --agent-dir <abs> [--dry-run]
//   pi-subagents-repair --agent-dir <abs> --apply --offline-confirm [--force-unknown-lock]
//                                              [--confirm-cleanup <runId>/<attemptId> --evidence-file <abs>]
//
// 退出码：0=修复完成（remaining unknown 单独报告）；2=参数/不支持 FS；3=未满足离线或身份前提；4=IO/耐久不确定。
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { RepairError, applyRepair, planRepair, type RepairPlan } from './runtime/repair.ts';
import { StorageError } from './storage/atomic.ts';

interface Args {
  agentDir: string;
  apply: boolean;
  offlineConfirm: boolean;
  forceUnknownLock: boolean;
  confirmCleanup?: { runId: string; attemptId: string };
  evidenceFile?: string;
}

function parse(argv: string[]): Args {
  let agentDir: string | undefined;
  let apply = false;
  let offlineConfirm = false;
  let forceUnknownLock = false;
  let confirmCleanup: { runId: string; attemptId: string } | undefined;
  let evidenceFile: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] as string;
    if (flag === '--agent-dir') {
      agentDir = argv[index + 1];
      index += 1;
    } else if (flag === '--apply') {
      apply = true;
    } else if (flag === '--dry-run') {
      apply = false;
    } else if (flag === '--offline-confirm') {
      offlineConfirm = true;
    } else if (flag === '--force-unknown-lock') {
      forceUnknownLock = true;
    } else if (flag === '--confirm-cleanup') {
      const value = argv[index + 1] ?? '';
      const [runId, attemptId] = value.split('/');
      if (runId === undefined || attemptId === undefined || runId.length === 0 || attemptId.length === 0) usage('--confirm-cleanup expects <runId>/<attemptId>');
      confirmCleanup = { runId, attemptId };
      index += 1;
    } else if (flag === '--evidence-file') {
      evidenceFile = argv[index + 1];
      index += 1;
    } else {
      usage(`unknown argument: ${flag}`);
    }
  }
  if (agentDir === undefined) usage('--agent-dir is required');
  return {
    agentDir: path.resolve(agentDir),
    apply,
    offlineConfirm,
    forceUnknownLock,
    ...(confirmCleanup === undefined ? {} : { confirmCleanup }),
    ...(evidenceFile === undefined ? {} : { evidenceFile }),
  };
}

function usage(message: string): never {
  console.error(JSON.stringify({ error: 'USAGE', message, usage: 'pi-subagents-repair --agent-dir <abs> [--dry-run | --apply --offline-confirm]' }));
  process.exit(2);
}

function fail(code: string, message: string): never {
  console.error(JSON.stringify({ error: code, message }));
  process.exit(code === 'UNSUPPORTED_AGENT_DIR' ? 2 : code === 'LIVE_WRITER' || code === 'OFFLINE_CONFIRM_REQUIRED' || code === 'LOCK_IDENTITY_UNREADABLE' || code === 'EVIDENCE_INVALID' ? 3 : 4);
}

function assertAgentDir(agentDir: string): void {
  let resolved: string;
  try {
    resolved = realpathSync(agentDir);
  } catch {
    fail('EVIDENCE_INVALID', `agent dir is not accessible: ${agentDir}`);
  }
  if (!statSync(resolved).isDirectory()) fail('EVIDENCE_INVALID', `agent dir is not a directory: ${agentDir}`);
}

/** 用户提供的清理证据：必须指明被检查的进程身份与时间，拒绝空证据。 */
function validateEvidence(file: string, slotRef: { runId: string; attemptId: string }, plan: RepairPlan): Record<string, unknown> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    fail('EVIDENCE_INVALID', `evidence file is unreadable: ${file}`);
  }
  const required = ['runId', 'attemptId', 'pid', 'start', 'checkedAt', 'scope'];
  for (const key of required) {
    if (parsed[key] === undefined || parsed[key] === null || parsed[key] === '') fail('EVIDENCE_INVALID', `evidence is missing ${key}`);
  }
  if (parsed.runId !== slotRef.runId || parsed.attemptId !== slotRef.attemptId) fail('EVIDENCE_INVALID', 'evidence does not match the requested attempt');
  const slot = plan.slots.find((entry) => entry.record?.ref.runId === slotRef.runId && entry.record?.ref.attemptId === slotRef.attemptId);
  if (slot?.record === undefined) fail('EVIDENCE_INVALID', 'no slot reservation for the requested attempt');
  if (slot.record.pid !== parsed.pid || slot.record.start !== parsed.start) fail('EVIDENCE_INVALID', 'evidence does not match the recorded executor identity');
  return parsed;
}

function summarize(plan: RepairPlan): unknown {
  return {
    agentDir: plan.agentDir,
    lock: { exists: plan.lock.exists, readable: plan.lock.readable, stale: plan.lock.stale, reason: plan.lock.reason, pid: plan.lock.record?.pid ?? null, start: plan.lock.record?.start ?? null },
    slots: plan.slots.map((slot) => ({ ref: slot.record === undefined ? null : `${slot.record.ref.runId}/${slot.record.ref.attemptId}`, state: slot.record?.state ?? null, action: slot.action, reason: slot.reason })),
    blockers: plan.blockers,
    remainingUnknown: plan.remainingUnknown,
  };
}

const args = parse(process.argv.slice(2));
assertAgentDir(args.agentDir);
try {
  if (!args.apply) {
    console.log(JSON.stringify({ mode: 'dry-run', plan: summarize(planRepair(args.agentDir)) }, null, 2));
    process.exit(0);
  }
  if (args.confirmCleanup !== undefined) {
    if (args.evidenceFile === undefined) fail('EVIDENCE_INVALID', '--confirm-cleanup requires --evidence-file');
    const plan = planRepair(args.agentDir);
    const evidence = validateEvidence(args.evidenceFile, args.confirmCleanup, plan);
    const result = applyRepair(args.agentDir, {
      offlineConfirm: args.offlineConfirm,
      ...(args.forceUnknownLock ? { forceUnknownLock: true } : {}),
      cleanupConfirmed: (ref) => ref.runId === args.confirmCleanup?.runId && ref.attemptId === args.confirmCleanup?.attemptId,
    });
    console.log(JSON.stringify({ mode: 'apply', confirmedCleanup: { ref: `${args.confirmCleanup.runId}/${args.confirmCleanup.attemptId}`, evidence }, backupDir: result.backupDir, removedLock: result.removedLock, releasedSlots: result.releasedSlots, plan: summarize(result.plan) }, null, 2));
    process.exit(0);
  }
  const result = applyRepair(args.agentDir, { offlineConfirm: args.offlineConfirm, ...(args.forceUnknownLock ? { forceUnknownLock: true } : {}) });
  console.log(JSON.stringify({ mode: 'apply', backupDir: result.backupDir, removedLock: result.removedLock, releasedSlots: result.releasedSlots, plan: summarize(result.plan) }, null, 2));
  process.exit(result.plan.remainingUnknown.length === 0 ? 0 : 0);
} catch (error) {
  if (error instanceof RepairError) fail(error.code, error.message);
  if (error instanceof StorageError) fail(error.code, error.message);
  fail('REPAIR_FAILED', error instanceof Error ? error.message : String(error));
}
