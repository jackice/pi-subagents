import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StorageError, atomicWriteFile } from '../../src/storage/atomic.ts';

test('[P1-04] atomicWriteFile reports DURABILITY_UNCERTAIN after rename when the directory cannot be fsynced', {
  skip: process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0,
}, async () => {
  const dir = await mkdtemp(path.join(realpathSync(tmpdir()), 'atomic-durability-'));
  const target = path.join(dir, 'run.json');
  try {
    // 0o300：允许创建/重命名（写+执行），但目录不可读 → rename 后 fsyncDir 失败
    await chmod(dir, 0o300);
    assert.throws(() => atomicWriteFile(target, '{"state":"succeeded"}'), (error: unknown) => {
      assert.ok(error instanceof StorageError);
      assert.equal(error.code, 'DURABILITY_UNCERTAIN');
      return true;
    });
    // rename 已提交：目标文件内容已是新终态，只是持久性未确认
    await chmod(dir, 0o700);
    assert.equal(await readFile(target, 'utf8'), '{"state":"succeeded"}');
  } finally {
    await chmod(dir, 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
