import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ReviewEvidenceError, buildReviewEvidence, parseStatus } from '../../src/integration/review-package.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function repo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'review-evidence-'));
  git(root, ['init']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'test']);
  await writeFile(path.join(root, 'a.txt'), 'base\n', 'utf8');
  await writeFile(path.join(root, 'old name.txt'), 'rename me\n', 'utf8');
  await writeFile(path.join(root, 'deleted.txt'), 'bye\n', 'utf8');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);
  return root;
}

test('[T55] parses porcelain v1 NUL records including renames with spaces', () => {
  assert.deepEqual(parseStatus(' M a.txt\u0000R  new name.txt\u0000old name.txt\u0000?? 未跟踪.txt\u0000'), [
    { status: ' M', path: 'a.txt' },
    { status: 'R ', path: 'new name.txt', oldPath: 'old name.txt' },
    { status: '??', path: '未跟踪.txt' },
  ]);
});

test('[T55] collects staged, unstaged, untracked, rename and delete evidence with hashes', async () => {
  const root = await repo();
  const out = await mkdtemp(path.join(tmpdir(), 'review-out-'));
  try {
    await writeFile(path.join(root, 'a.txt'), 'changed\n', 'utf8');
    await rename(path.join(root, 'old name.txt'), path.join(root, 'new name.txt'));
    await unlink(path.join(root, 'deleted.txt'));
    await writeFile(path.join(root, 'staged-extra.txt'), 'staged\n', 'utf8');
    git(root, ['add', '-A']);
    await writeFile(path.join(root, '未跟踪 文件.txt'), 'untracked\n', 'utf8');

    const evidence = await buildReviewEvidence({ cwd: root, outputDir: out, label: 'one' });
    const paths = evidence.files.map((file) => file.path);
    assert.ok(paths.includes('new name.txt'), JSON.stringify(paths));
    assert.ok(paths.includes('未跟踪 文件.txt'));
    assert.ok(paths.includes('deleted.txt'));
    const renamed = evidence.files.find((file) => file.path === 'new name.txt');
    assert.equal(renamed?.oldPath, 'old name.txt');
    assert.match(renamed?.sha256 ?? '', /^[a-f0-9]{64}$/);
    const deleted = evidence.files.find((file) => file.path === 'deleted.txt');
    assert.equal(deleted?.coverage, 'missing');
    assert.equal(evidence.coverage, 'complete');
    assert.equal(evidence.unborn, false);
    assert.match(evidence.diff, /changed/);
    const markdown = await readFile(evidence.file, 'utf8');
    assert.match(markdown, /fingerprint:/);
    const manifest = JSON.parse(await readFile(evidence.manifestFile, 'utf8')) as { fingerprint: string };
    assert.equal(manifest.fingerprint, evidence.fingerprint);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test('[T55] evidence must be written outside the reviewed worktree', async () => {
  const root = await repo();
  try {
    await assert.rejects(
      buildReviewEvidence({ cwd: root, outputDir: path.join(root, 'out'), label: 'inside' }),
      (error: unknown) => error instanceof ReviewEvidenceError && error.code === 'EVIDENCE_DIR_INSIDE_WORKTREE',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T56] unborn repositories are explicit and non-git directories are rejected', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'review-unborn-'));
  const out = await mkdtemp(path.join(tmpdir(), 'review-unborn-out-'));
  try {
    git(root, ['init']);
    await writeFile(path.join(root, 'fresh.txt'), 'fresh\n', 'utf8');
    git(root, ['add', 'fresh.txt']);
    const evidence = await buildReviewEvidence({ cwd: root, outputDir: out, label: 'unborn' });
    assert.equal(evidence.unborn, true);
    assert.equal(evidence.head, null);
    assert.match(evidence.diff, /fresh/);
    await assert.rejects(
      buildReviewEvidence({ cwd: out, outputDir: out, label: 'nongit' }),
      (error: unknown) => error instanceof ReviewEvidenceError && (error.code === 'NOT_A_GIT_REPO' || error.code === 'EVIDENCE_DIR_INSIDE_WORKTREE'),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test('[T56] symlinks and oversized files are reported as coverage gaps, not hashed blindly', async () => {
  const root = await repo();
  const out = await mkdtemp(path.join(tmpdir(), 'review-gaps-'));
  try {
    const outside = await mkdtemp(path.join(tmpdir(), 'review-outside-'));
    try {
      await writeFile(path.join(outside, 'secret.txt'), 'secret\n', 'utf8');
      await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
      const evidence = await buildReviewEvidence({ cwd: root, outputDir: out, label: 'gaps' });
      const link = evidence.files.find((file) => file.path === 'link.txt');
      assert.equal(link?.coverage, 'skipped');
      assert.equal(link?.sha256, undefined, 'symlink targets must not be hashed');
      assert.equal(evidence.coverage, 'incomplete', 'a skipped path must downgrade coverage instead of silently passing');
      assert.ok(evidence.reasons.some((reason) => /symlink/i.test(reason)) || link?.reason !== undefined);
      assert.doesNotMatch(evidence.diff + JSON.stringify(evidence.files), /secret/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test('[T55] evidence from a subdirectory hashes repo-relative paths and keeps output outside the repo', async () => {
  const root = await repo();
  const outside = await mkdtemp(path.join(tmpdir(), 'review-subdir-out-'));
  try {
    const sub = path.join(root, 'pkg', 'nested');
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, 'a.txt'), 'sub change\n', 'utf8');
    const evidence = await buildReviewEvidence({ cwd: sub, outputDir: outside, label: 'subdir' });
    const file = evidence.files.find((entry) => entry.path === 'pkg/nested/a.txt');
    assert.ok(file, `expected repo-relative path, got ${evidence.files.map((entry) => entry.path).join(',')}`);
    assert.match(file.sha256 ?? '', /^[a-f0-9]{64}$/, 'the hashed file must be resolved from the repo root');
    await assert.rejects(
      buildReviewEvidence({ cwd: sub, outputDir: path.join(root, 'evidence'), label: 'inside-repo' }),
      (error: unknown) => error instanceof ReviewEvidenceError && error.code === 'EVIDENCE_DIR_INSIDE_WORKTREE',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
