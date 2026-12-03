import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { processStart } from './process-tree.ts';
import { fsyncDir } from '../storage/atomic.ts';

/**
 * 单个 agentDir 的进程间互斥边界（计划 H1-03）。
 *
 * 技术：同目录 temp（wx/0600）完整写 + fsync + `linkSync(temp, lock)` 独占创建 + 目录 fsync。
 * 释放时重读并校验 pid/start/token 与 inode，只删除自己的锁。
 *
 * 约束：临界区必须同步、无 await、无嵌套、无网络/Git/模型/UI/全历史扫描。
 * 不在线拆除他人/陈旧锁：修复走离线 CLI（H1-03a）。
 */
export class RuntimeLockError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'RuntimeLockError';
    this.code = code;
  }
}

export interface RuntimeLockRecord {
  version: 1;
  pid: number;
  start: string | null;
  token: string;
  createdAt: number;
}

export const LOCK_WAIT_BUDGET_MS = 2000;
const BACKOFF_START_MS = 10;
const BACKOFF_MAX_MS = 100;
const UNSUPPORTED_CODES = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL']);

export function runtimeLockPath(agentDir: string): string {
  return path.join(agentDir, 'subagents', 'runtime', 'transaction.lock');
}

export function readRuntimeLock(agentDir: string): { record?: RuntimeLockRecord; inode?: number } | undefined {
  const lockPath = runtimeLockPath(agentDir);
  if (!existsSync(lockPath)) return undefined;
  try {
    const stat = lstatSync(lockPath);
    const record = JSON.parse(readFileSync(lockPath, 'utf8')) as RuntimeLockRecord;
    return { record, inode: stat.ino };
  } catch {
    return { };
  }
}

/**
 * 同步获取+执行+释放，遇到 contention 时用 Atomics.wait 做有界短睡重试。
 * 仅用于必须同步完成的短写路径（RunStore.save）；不允许在锁内等待模型/网络。
 */
export function withRuntimeLockRetry<T>(agentDir: string, fn: () => T, options: { attempts?: number; delayMs?: number } = {}): T {
  const attempts = options.attempts ?? 40;
  const delayMs = options.delayMs ?? 5;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return withRuntimeLock(agentDir, fn);
    } catch (error) {
      if (!(error instanceof RuntimeLockError) || error.code !== 'LOCK_HELD' || attempt + 1 >= attempts) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

/** 同步获取+执行+释放。contention 抛 LOCK_HELD，交由异步入口退避重试。 */
export function withRuntimeLock<T>(agentDir: string, fn: () => T): T {
  const held = acquireRuntimeLock(agentDir);
  try {
    return fn();
  } finally {
    releaseRuntimeLock(agentDir, held);
  }
}

/**
 * 异步入口：锁外有界退避（10→100ms，总 2s，受 AbortSignal）。
 * 超时返回 RUNTIME_BUSY；临界区本身仍是同步函数。
 */
export async function withRuntimeLockAsync<T>(agentDir: string, fn: () => T, options: { signal?: AbortSignal | undefined; budgetMs?: number } = {}): Promise<T> {
  const budget = options.budgetMs ?? LOCK_WAIT_BUDGET_MS;
  const deadline = Date.now() + budget;
  let delay = BACKOFF_START_MS;
  for (;;) {
    if (options.signal?.aborted === true) throw new RuntimeLockError('lock wait aborted', 'ABORTED');
    try {
      return withRuntimeLock(agentDir, fn);
    } catch (error) {
      if (!(error instanceof RuntimeLockError) || error.code !== 'LOCK_HELD') throw error;
      if (Date.now() >= deadline) {
        throw new RuntimeLockError(`runtime lock busy for ${budget}ms; run the offline repair CLI if this persists`, 'RUNTIME_BUSY');
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    }
  }
}

interface HeldLock {
  token: string;
  inode: number;
}

function acquireRuntimeLock(agentDir: string): HeldLock {
  const lockPath = runtimeLockPath(agentDir);
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const record: RuntimeLockRecord = { version: 1, pid: process.pid, start: processStart(process.pid), token, createdAt: Date.now() };
  const tmp = `${lockPath}.${process.pid}.${token}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, JSON.stringify(record), undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, lockPath);
    // 锁是 tmp 的硬链接；link 成功后必须删除 tmp，避免遗留 `*.tmp`。
    unlinkSync(tmp);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    try {
      unlinkSync(tmp);
    } catch {
      // 清理自己的临时文件
    }
    if (UNSUPPORTED_CODES.has(code)) {
      throw new RuntimeLockError(`agentDir does not support exclusive locks: ${code}`, 'UNSUPPORTED_AGENT_DIR');
    }
    if (code === 'EEXIST') throw new RuntimeLockError('runtime lock is held by another process', 'LOCK_HELD');
    throw error;
  }
  fsyncDir(path.dirname(lockPath));
  const inode = lstatSync(lockPath).ino;
  return { token, inode };
}

function releaseRuntimeLock(agentDir: string, held: HeldLock): void {
  const lockPath = runtimeLockPath(agentDir);
  let record: RuntimeLockRecord | undefined;
  let inode: number | undefined;
  try {
    inode = lstatSync(lockPath).ino;
    record = JSON.parse(readFileSync(lockPath, 'utf8')) as RuntimeLockRecord;
  } catch {
    throw new RuntimeLockError('runtime lock disappeared before release; ownership not verifiable', 'LOCK_OWNERSHIP_LOST');
  }
  if (record.token !== held.token || record.pid !== process.pid || inode !== held.inode) {
    throw new RuntimeLockError('runtime lock is no longer owned by this process', 'LOCK_OWNERSHIP_LOST');
  }
  unlinkSync(lockPath);
  fsyncDir(path.dirname(lockPath));
}
