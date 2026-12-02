import { execFileSync } from 'node:child_process';

export function processStart(pid: number): string | null {
  try {
    const value = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return value.length === 0 ? null : value;
  } catch {
    return null;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function directChildren(pid: number): number[] {
  try {
    const text = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim();
    return text.length === 0 ? [] : text.split('\n').map(Number).filter((value) => Number.isInteger(value));
  } catch {
    return [];
  }
}

export function descendantPids(pid: number): number[] {
  const found: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (const child of directChildren(current)) {
      if (!found.includes(child)) {
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found;
}

function signal(pid: number, value: NodeJS.Signals): void {
  try {
    process.kill(pid, value);
  } catch {
    // 进程已退出
  }
}

export async function killDescendants(pid: number, options: { graceMs?: number; pollMs?: number; expectedStart?: string } = {}): Promise<number[]> {
  if (options.expectedStart !== undefined && processStart(pid) !== options.expectedStart) return [];
  const pids = descendantPids(pid);
  if (pids.length === 0) return [];
  for (const child of pids.slice().reverse()) signal(child, 'SIGTERM');
  const graceMs = options.graceMs ?? 500;
  const pollMs = options.pollMs ?? 25;
  const deadline = Date.now() + graceMs;
  let survivors = pids.filter(isAlive);
  while (survivors.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    survivors = pids.filter(isAlive);
  }
  for (const child of survivors) signal(child, 'SIGKILL');
  return pids;
}

export function processGroupOf(pid: number): number | undefined {
  try {
    const text = execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const value = Number(text);
    return Number.isInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function groupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}

export async function killProcessGroups(groups: Iterable<number>, options: { graceMs?: number; pollMs?: number; expectedStarts?: ReadonlyMap<number, string> } = {}): Promise<number[]> {
  const ownGroup = processGroupOf(process.pid);
  const targets = [...new Set(groups)].filter((group) => {
    if (group <= 0 || group === ownGroup) return false;
    const expected = options.expectedStarts?.get(group);
    return expected === undefined || processStart(group) === expected;
  });
  if (targets.length === 0) return [];
  for (const group of targets) signal(-group, 'SIGTERM');
  const graceMs = options.graceMs ?? 500;
  const pollMs = options.pollMs ?? 25;
  const deadline = Date.now() + graceMs;
  let survivors = targets.filter(groupAlive);
  while (survivors.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    survivors = targets.filter(groupAlive);
  }
  for (const group of survivors) signal(-group, 'SIGKILL');
  return targets;
}
