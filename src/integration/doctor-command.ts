import { existsSync, lstatSync, readdirSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { doctorLaunch, type LaunchDoctorReport } from '../runtime/doctor.ts';
import { planRepair } from '../runtime/repair.ts';
import { formatFailureDiagnostic } from '../runtime/error-codes.ts';
import type { CapacityContentionDiagnostic } from '../runtime/subagent-service.ts';

export const DOCTOR_USAGE = 'Usage: /subagents doctor [--launch <launchDir>]';

export type ParsedDoctorArgs = { kind: 'help' } | { kind: 'doctor'; launchDir?: string };

export class DoctorCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'DoctorCommandError';
    this.code = code;
  }
}

export function parseDoctorArgs(raw: string): ParsedDoctorArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0 || tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  let launchDir: string | undefined;
  for (let index = 0; index < tokens.length; index += 1) {
    const flag = tokens[index];
    if (flag !== '--launch') throw new DoctorCommandError(`unknown argument: ${String(flag)}`, 'USAGE');
    const value = tokens[index + 1];
    if (value === undefined || value.startsWith('--')) throw new DoctorCommandError('--launch requires a directory', 'USAGE');
    launchDir = value;
    index += 1;
  }
  return { kind: 'doctor', ...(launchDir === undefined ? {} : { launchDir }) };
}

function collectLaunchDirs(directory: string, depth: number, maxDepth: number, maxDirs: number, output: string[]): void {
  if (depth > maxDepth || output.length >= maxDirs) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (output.length >= maxDirs) return;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'launch' && existsSync(path.join(full, 'launch.json'))) output.push(full);
      collectLaunchDirs(full, depth + 1, maxDepth, maxDirs, output);
    }
  }
}

export function discoverLaunchDirs(options: { agentDir?: string; maxDepth?: number; maxDirs?: number } = {}): string[] {
  const agentDir = options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
  const root = path.join(agentDir, 'subagents');
  let rootStat: Stats;
  try {
    rootStat = lstatSync(root);
  } catch {
    throw new DoctorCommandError(`no subagent storage at ${root}; pass --launch`, 'NO_STORAGE');
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new DoctorCommandError(`unsafe subagent storage root: ${root}`, 'UNSAFE_STORAGE');
  }
  const output: string[] = [];
  collectLaunchDirs(root, 0, options.maxDepth ?? 5, options.maxDirs ?? 64, output);
  return output;
}

export function assertLaunchDir(launchDir: string): void {
  const stat = lstatSync(launchDir);
  if (stat.isSymbolicLink()) throw new DoctorCommandError(`launch dir must not be a symlink: ${launchDir}`, 'UNSAFE_LAUNCH');
  if (!stat.isDirectory()) throw new DoctorCommandError(`launch dir is not a directory: ${launchDir}`, 'UNSAFE_LAUNCH');
}

export function readDoctorReport(launchDir: string): LaunchDoctorReport {
  const base = path.dirname(launchDir);
  const identityPath = path.join(base, 'identity.json');
  const resultPath = path.join(base, 'result.json');
  const eventsPath = path.join(base, 'events.jsonl');
  return doctorLaunch({
    launchDir,
    ...(existsSync(identityPath) ? { identityPath } : {}),
    ...(existsSync(resultPath) ? { resultPath } : {}),
    ...(existsSync(eventsPath) ? { eventsPath } : {}),
  });
}

/**
 * 运行期只读诊断：锁、容量槽、需要离线维修的事项，并给出可执行命令。
 * 不修改任何文件；真正修复走 `pi-subagents-repair`（需要离线窗口）。
 */
export function formatRuntimeReport(agentDir?: string, options: { capacityContention?: readonly CapacityContentionDiagnostic[] } = {}): string {
  const dir = agentDir ?? process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
  const plan = planRepair(dir);
  const lines: string[] = [`agentDir=${dir}`];
  lines.push(plan.lock.exists
    ? `lock: present readable=${plan.lock.readable} stale=${plan.lock.stale} ${plan.lock.reason}`
    : 'lock: absent');
  if (plan.lock.record !== undefined) lines.push(`lock owner: pid=${plan.lock.record.pid} start=${plan.lock.record.start ?? 'unknown'}`);
  const byAction = new Map<string, number>();
  for (const slot of plan.slots) byAction.set(slot.action, (byAction.get(slot.action) ?? 0) + 1);
  lines.push(`slots: ${plan.slots.length === 0 ? 'none' : [...byAction.entries()].map(([action, count]) => `${action}=${count}`).join(' ')}`);
  for (const ref of plan.remainingUnknown) lines.push(`unknown cleanup: ${ref}`);
  for (const blocker of plan.blockers) lines.push(`blocker: ${formatFailureDiagnostic(blocker)}`);
  for (const entry of options.capacityContention ?? []) {
    lines.push(`capacity contention: ${entry.runId}/${entry.attemptId} attempts=${entry.attempts} wait=${entry.nextDelayMs}ms code=${entry.code} → ${entry.recovery}`);
  }
  if (plan.lock.exists || plan.slots.length > 0) {
    lines.push('repair (offline; stop every Pi/Runner using this agentDir first):');
    lines.push(`  pi-subagents-repair --agent-dir ${dir} --dry-run`);
    lines.push(`  pi-subagents-repair --agent-dir ${dir} --apply --offline-confirm`);
  }
  return lines.join('\n');
}

export function formatDoctorReport(report: LaunchDoctorReport): string {
  return [
    `status=${report.status} safeToRelaunch=${report.safeToRelaunch} events=${report.evidence.eventCount}`,
    ...report.findings.map((line) => `finding: ${line}`),
    ...report.actions.map((line) => `action: ${line}`),
  ].join('\n');
}
