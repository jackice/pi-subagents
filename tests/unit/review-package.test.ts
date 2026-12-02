import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildReviewPackage } from '../../src/integration/review-package.ts';

test('builds a review package with diff and file hashes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'review-package-'));
  try {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'base\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
    await writeFile(path.join(root, 'a.txt'), 'changed\n', 'utf8');
    await mkdir(path.join(root, 'out'), { recursive: true });
    const pkg = buildReviewPackage(root, path.join(root, 'out'), 'one');
    assert.equal(pkg.files[0]?.path, 'a.txt');
    assert.match(pkg.files[0]?.sha256 ?? '', /^[a-f0-9]{64}$/);
    const text = await readFile(pkg.file, 'utf8');
    assert.match(text, /changed/);
    assert.match(text, /sha256=/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
