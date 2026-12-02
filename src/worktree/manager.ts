import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class WorktreeError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'WorktreeError';
    this.code = code;
  }
}

export interface WorktreeLease {
  leaseId: string;
  root: string;
  worktree: string;
  runId: string;
}

function canonicalGitRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  } catch {
    throw new WorktreeError(`not a git repository: ${cwd}`, 'NOT_GIT');
  }
}

export class WorktreeManager {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  private lockPath(repoRoot: string): string {
    const key = Buffer.from(repoRoot).toString('base64url');
    return path.join(this.root, 'locks', `${key}.lock`);
  }

  private leasePath(leaseId: string): string {
    return path.join(this.root, 'leases', `${leaseId}.json`);
  }

  acquire(input: { cwd: string; runId: string }): WorktreeLease {
    const repoRoot = canonicalGitRoot(input.cwd);
    const lockPath = this.lockPath(repoRoot);
    mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    let fd: number;
    try {
      fd = openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new WorktreeError(`worktree root is already leased: ${repoRoot}`, 'WORKTREE_CONFLICT');
      }
      throw error;
    }
    const leaseId = randomUUID();
    const worktree = path.join(this.root, 'trees', leaseId);
    try {
      writeSync(fd, JSON.stringify({ leaseId, root: repoRoot, runId: input.runId, worktree }), undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      execFileSync('git', ['worktree', 'add', '--detach', worktree, 'HEAD'], { cwd: repoRoot, stdio: 'ignore' });
    } catch (error) {
      rmSync(lockPath, { force: true });
      throw new WorktreeError(`failed to create worktree: ${String(error)}`, 'WORKTREE_CREATE_FAILED');
    }
    const lease: WorktreeLease = { leaseId, root: repoRoot, worktree, runId: input.runId };
    mkdirSync(path.dirname(this.leasePath(leaseId)), { recursive: true, mode: 0o700 });
    const tmp = `${this.leasePath(leaseId)}.${process.pid}.${randomUUID()}.tmp`;
    const out = openSync(tmp, 'w', 0o600);
    try {
      writeSync(out, JSON.stringify(lease, null, 2), undefined, 'utf8');
      fsyncSync(out);
    } finally {
      closeSync(out);
    }
    renameSync(tmp, this.leasePath(leaseId));
    return lease;
  }

  read(leaseId: string): WorktreeLease {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(leaseId)) throw new WorktreeError('invalid lease id', 'INVALID_LEASE');
    const file = this.leasePath(leaseId);
    if (!existsSync(file)) throw new WorktreeError(`worktree lease not found: ${leaseId}`, 'LEASE_NOT_FOUND');
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as WorktreeLease;
    } catch (error) {
      throw new WorktreeError(`invalid worktree lease: ${String(error)}`, 'CORRUPT_LEASE');
    }
  }

  release(leaseId: string, options: { remove?: boolean } = {}): void {
    const lease = this.read(leaseId);
    if (options.remove === true) {
      try { execFileSync('git', ['worktree', 'remove', '--force', lease.worktree], { cwd: lease.root, stdio: 'ignore' }); } catch { /* keep lease release best effort */ }
    }
    rmSync(this.lockPath(lease.root), { force: true });
    rmSync(this.leasePath(leaseId), { force: true });
  }
}
