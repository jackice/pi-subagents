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

test('[P1-09] dangling symlinks and unverifiable paths are rejected', async () => {
  const base = await mkdtemp(path.join(realpathSync(tmpdir()), 'read-scope-dangling-'));
  try {
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    const roots = await readScopeRoots([root]);
    // 悬空 symlink → 工作区外尚不存在的文件
    await symlink(path.join(outside, 'new.txt'), path.join(root, 'dangling-file.txt'));
    assert.equal(isPathAllowed(roots, path.join(root, 'dangling-file.txt')), false);
    // 悬空 symlink 作为中间目录
    await symlink(path.join(outside, 'missing-dir'), path.join(root, 'dangling-dir'));
    assert.equal(isPathAllowed(roots, path.join(root, 'dangling-dir', 'new.txt')), false);
    // symlink 指向工作区外已存在目录 + 新文件
    await symlink(outside, path.join(root, 'outside-link'));
    assert.equal(isPathAllowed(roots, path.join(root, 'outside-link', 'new.txt')), false);
    // 普通不存在的新文件仍允许
    assert.equal(isPathAllowed(roots, path.join(root, 'ok', 'new.txt')), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
