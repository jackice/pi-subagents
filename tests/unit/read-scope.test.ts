import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isPathAllowed, pathFromToolInput, readScopeRoots } from '../../src/runtime/read-scope.ts';

test('[H1-04] read scope allows only canonical roots and their descendants', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'read-scope-'));
  try {
    const inside = path.join(root, 'src', 'a.ts');
    await mkdir(path.dirname(inside), { recursive: true });
    await writeFile(inside, 'x');
    const roots = await readScopeRoots([root]);
    assert.equal(isPathAllowed(roots, inside), true);
    assert.equal(isPathAllowed(roots, path.join(root, '..', 'escape')), false);
    assert.equal(isPathAllowed(roots, '/etc/hosts'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-04] read scope rejects symlink escapes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'read-scope-link-'));
  try {
    const outside = await mkdtemp(path.join(tmpdir(), 'read-scope-outside-'));
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    const roots = await readScopeRoots([root]);
    assert.equal(isPathAllowed(roots, path.join(root, 'link.txt')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H1-04] read tools expose their target path, unknown tools do not', () => {
  assert.equal(pathFromToolInput('read', { path: '/tmp/a' }), '/tmp/a');
  assert.equal(pathFromToolInput('grep', { path: '/tmp/a' }), '/tmp/a');
  assert.equal(pathFromToolInput('ls', { path: '/tmp/a' }), '/tmp/a');
  assert.equal(pathFromToolInput('read', {}), undefined);
  assert.equal(pathFromToolInput('bash', { command: 'cat /etc/hosts' }), undefined);
  assert.equal(pathFromToolInput('edit', { path: '/tmp/a' }), '/tmp/a');
  assert.equal(pathFromToolInput('write', { path: '/tmp/a' }), '/tmp/a');
});

test('[P1-07] read scope resolves existing ancestors for new files under symlinked paths', async () => {
  const base = await mkdtemp(path.join(realpathSync(tmpdir()), 'read-scope-new-'));
  try {
    const root = path.join(base, 'root');
    await mkdir(root, { recursive: true });
    const linked = path.join(base, 'link-to-root');
    await symlink(root, linked);
    const roots = await readScopeRoots([root]);
    // 新建文件尚不存在：应解析最近已存在父目录的 realpath 后再判定
    assert.equal(isPathAllowed(roots, path.join(linked, 'sub', 'new.txt')), true);
    assert.equal(isPathAllowed(roots, path.join(linked, '..', 'outside-new.txt')), false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
