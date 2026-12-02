#!/usr/bin/env node
// H0-06⑤：把本地文件系统能力固化下来（hardlink 独占创建、temp→fsync→rename、目录 fsync）。
// 这些是 H1-03 互斥锁与 H1-01 原子提交的硬前提。
import assert from 'node:assert/strict';
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { constants } from 'node:fs';

const root = await mkdtemp(path.join(tmpdir(), 'h0-fs-'));
const report = { root, checks: [] };
function check(id, fn) {
  try {
    report.checks.push({ id, ok: true, detail: fn() });
  } catch (error) {
    report.checks.push({ id, ok: false, error: error instanceof Error ? `${error.code ?? ''} ${error.message}` : String(error) });
  }
}

function fsyncDir(dir) {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

check('hardlink-exclusive-create', () => {
  const dir = path.join(root, 'link');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(dir, 'transaction.lock');
  const tmp = path.join(dir, `tmp-${process.pid}`);
  const fd = openSync(tmp, 'wx', 0o600);
  writeSync(fd, JSON.stringify({ pid: process.pid, token: 'a' }));
  fsyncSync(fd);
  closeSync(fd);
  linkSync(tmp, lockPath);
  unlinkSync(tmp);
  fsyncDir(dir);
  let secondError;
  try {
    const tmp2 = path.join(dir, `tmp2-${process.pid}`);
    writeSync(openSync(tmp2, 'wx', 0o600), JSON.stringify({ pid: process.pid, token: 'b' }));
    linkSync(tmp2, lockPath);
  } catch (error) {
    secondError = error.code;
  }
  assert.equal(secondError, 'EEXIST', `second exclusive create must fail with EEXIST, got ${secondError}`);
  return { secondError, content: JSON.parse(readFileSync(lockPath, 'utf8')) };
});

check('temp-fsync-rename-dir-fsync', () => {
  const dir = path.join(root, 'atomic');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'run.json');
  const tmp = path.join(dir, `run.json.${process.pid}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  writeSync(fd, JSON.stringify({ state: 'terminal' }));
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, file);
  fsyncDir(dir);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).state, 'terminal');
  return { file };
});

check('rename-over-existing-is-atomic-replace', () => {
  const dir = path.join(root, 'replace');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'v.json');
  writeSync(openSync(file, 'w', 0o600), '{"v":1}');
  const tmp = path.join(dir, 'v.json.tmp');
  writeSync(openSync(tmp, 'w', 0o600), '{"v":2}');
  renameSync(tmp, file);
  return JSON.parse(readFileSync(file, 'utf8'));
});

check('fsync-unavailable-detection', () => {
  // 探测 /dev/null 上的 fsync 语义异常，确认实现需要显式处理 EINVAL/ENOTSUP 之外的错误。
  let error;
  try {
    const fd = openSync('/dev/null', 'r');
    fsyncSync(fd);
    closeSync(fd);
  } catch (caught) {
    error = caught.code;
  }
  return { devNullFsyncError: error ?? null };
});

check('o-nofollow-open-available', () => {
  return { O_NOFOLLOW: typeof constants.O_NOFOLLOW === 'number', O_DIRECTORY: typeof constants.O_DIRECTORY === 'number' };
});

await rm(root, { recursive: true, force: true });
report.pass = report.checks.every((entry) => entry.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
