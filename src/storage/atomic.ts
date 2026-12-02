import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

/**
 * 存储层错误。code 用于上层映射（PERSISTENCE_FAILED / CORRUPT_STATE / UNSAFE_PATH）。
 * 所有写路径失败都以异常暴露，读路径只返回"不可用"并留下可诊断记录。
 */
export class StorageError extends Error {
  readonly code: string;

  constructor(message: string, code = 'STORAGE_ERROR') {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** run/attempt/delegation ID 的安全格式：不以符号开头、不含路径分隔、不是点目录。 */
export function assertSafeId(id: string, label: string): void {
  if (!SAFE_ID.test(id) || id.includes('..')) {
    throw new StorageError(`unsafe ${label}: ${JSON.stringify(id)}`, 'UNSAFE_PATH');
  }
}

/** 受支持路径不得是 symlink；不存在视为合法（后续创建）。 */
export function assertNotSymlink(target: string, label: string): void {
  try {
    if (lstatSync(target).isSymbolicLink()) {
      throw new StorageError(`${label} must not be a symlink: ${target}`, 'UNSAFE_PATH');
    }
  } catch (error) {
    if (error instanceof StorageError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** 建私有目录（0700）并拒绝 symlink。 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNotSymlink(dir, 'directory');
}

export function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * temp → 完整写 → fsync → rename → 目录 fsync。
 * rename 成功后目录 fsync 失败时抛出 DURABILITY_UNCERTAIN：调用方不得当作"未提交"重试派发。
 */
export function atomicWriteFile(file: string, content: string): void {
  const dir = path.dirname(file);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, content, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    renamed = true;
    fsyncDir(dir);
  } catch (error) {
    if (!renamed) {
      try {
        unlinkSync(tmp);
      } catch {
        // 清理自己的临时文件失败不改变主错误
      }
    }
    if (renamed) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new StorageError(`durability uncertain after rename: ${file}: ${reason}`, 'DURABILITY_UNCERTAIN');
    }
    throw error;
  }
}

/**
 * 独占创建（write-once）：临时文件写全后 linkSync 到目标。已存在返回 false。
 * 调用方负责判断"内容相同=幂等重放 / 不同=冲突"。
 */
export function writeOnceFile(file: string, content: string): boolean {
  const dir = path.dirname(file);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, file);
    fsyncDir(dir);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // 已 link 或已删除
    }
  }
}

export function readTextFile(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  return readFileSync(file, 'utf8');
}

/** 读取并解析 JSON；损坏时抛 CORRUPT_STATE，由调用方决定隔离与报告。 */
export function readJsonFile(file: string): unknown {
  const text = readTextFile(file);
  if (text === undefined) throw new StorageError(`missing file: ${file}`, 'MISSING');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new StorageError(`invalid json: ${file}: ${error instanceof Error ? error.message : String(error)}`, 'CORRUPT_STATE');
  }
}
