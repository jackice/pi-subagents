import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorktreeManager } from '../../src/worktree/manager.ts';

async function repo(root: string): Promise<string> {
  const dir = path.join(root, 'repo');
  await mkdir(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir });
  await writeFile(path.join(dir, 'file.txt'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'file.txt'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('worktree lease rejects a second writer and allows a new repo root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worktree-'));
  try {
    const first = await repo(root);
    const secondRoot = path.join(root, 'second');
    await mkdir(secondRoot, { recursive: true });
    const second = await repo(secondRoot);
    const manager = new WorktreeManager(path.join(root, 'store'));
    const lease = manager.acquire({ cwd: first, runId: 'r1' });
    assert.equal(manager.read(lease.leaseId).root, await realpath(first));
    assert.throws(() => manager.acquire({ cwd: first, runId: 'r2' }), /already leased/);
    const other = manager.acquire({ cwd: second, runId: 'r3' });
    await writeFile(path.join(lease.worktree, 'file.txt'), 'from worktree\n', 'utf8');
    assert.equal(await readFile(path.join(other.worktree, 'file.txt'), 'utf8'), 'base\n');
    manager.release(lease.leaseId);
    manager.release(other.leaseId);
    const again = manager.acquire({ cwd: first, runId: 'r4' });
    manager.release(again.leaseId, { remove: true });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
