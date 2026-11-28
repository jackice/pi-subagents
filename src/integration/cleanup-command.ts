import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { assertLaunchDir, discoverLaunchDirs, readDoctorReport } from './doctor-command.ts';
import { ControllerLeaseStore, type LeaseRecord } from '../runtime/lease.ts';
import { LaunchStore, type CleanupRecord } from '../runtime/launch.ts';
import type { DoctorStatus, LaunchDoctorReport } from '../runtime/doctor.ts';

export const CLEANUP_USAGE = 'Usage: /subagents cleanup [--launch <launchDir>] [--reason <text>]';
export const CLEANUP_ELIGIBLE: readonly DoctorStatus[] = ['pending', 'interrupted', 'unknown'];

export type ParsedCleanupArgs = { kind: 'help' } | { kind: 'cleanup'; launchDir?: string; reason: string };

export class CleanupCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'CleanupCommandError';
    this.code = code;
  }
}

export function parseCleanupArgs(raw: string): ParsedCleanupArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0 || tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  let launchDir: string | undefined;
  let reason = 'user-confirmed-via-/subagents cleanup';
  for (let index = 0; index < tokens.length; index += 1) {
    const flag = tokens[index];
    if (flag === '--launch') {
      const value = tokens[index + 1];
      if (value === undefined || value.startsWith('--')) throw new CleanupCommandError('--launch requires a directory', 'USAGE');
      launchDir = value;
      index += 1;
    } else if (flag === '--reason') {
      const value = tokens[index + 1];
      if (value === undefined || value.startsWith('--')) throw new CleanupCommandError('--reason requires text', 'USAGE');
      let valueIndex = index + 1;
      reason = value;
      while (tokens[valueIndex + 1] !== undefined && !tokens[valueIndex + 1]?.startsWith('--')) {
        valueIndex += 1;
        const next = tokens[valueIndex];
        if (next === undefined) break;
        reason = `${reason} ${next}`;
      }
      index = valueIndex;
    } else {
      throw new CleanupCommandError(`unknown argument: ${String(flag)}`, 'USAGE');
    }
  }
  return { kind: 'cleanup', reason, ...(launchDir === undefined ? {} : { launchDir }) };
}

export interface CleanupResult {
  report: LaunchDoctorReport;
  cleanup: CleanupRecord;
  releasedLease?: LeaseRecord;
}

function readLeaseForCleanup(launchDir: string): { store: ControllerLeaseStore; record: LeaseRecord } | undefined {
  const leaseDir = path.join(path.dirname(launchDir), 'lease');
  if (!existsSync(leaseDir)) return undefined;
  if (lstatSync(leaseDir).isSymbolicLink()) throw new CleanupCommandError(`lease dir must not be a symlink: ${leaseDir}`, 'UNSAFE_LEASE');
  const store = new ControllerLeaseStore(leaseDir);
  const record = store.read();
  return record === undefined ? undefined : { store, record };
}

export function confirmCleanupProduct(input: {
  launchDir: string;
  reason: string;
  confirmedBy: string;
}): CleanupResult {
  assertLaunchDir(input.launchDir);
  const report = readDoctorReport(input.launchDir);
  if (report.status === 'cleaned') throw new CleanupCommandError('cleanup already confirmed', 'ALREADY_CLEANED');
  if (!CLEANUP_ELIGIBLE.includes(report.status)) {
    throw new CleanupCommandError(`cleanup is not eligible for status=${report.status}`, 'CLEANUP_NOT_ELIGIBLE');
  }
  const lease = readLeaseForCleanup(input.launchDir);
  const cleanup = new LaunchStore(input.launchDir).confirmCleanup({
    confirmedBy: input.confirmedBy,
    reason: input.reason,
  });
  lease?.store.release(lease.record.leaseId);
  return { report, cleanup, ...(lease === undefined ? {} : { releasedLease: lease.record }) };
}

export { assertLaunchDir, discoverLaunchDirs };
