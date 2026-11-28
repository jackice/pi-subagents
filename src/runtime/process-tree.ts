import { execFileSync } from 'node:child_process';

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

export async function killDescendants(pid: number, options: { graceMs?: number; pollMs?: number } = {}): Promise<number[]> {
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
