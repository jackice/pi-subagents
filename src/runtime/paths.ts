import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

/**
 * Runtime 代际路径的唯一来源（H1-01）。
 *
 * v1 保持现有生产布局不变；v2 写入独立的 `subagents/runtime-v2`，通过持久 manifest
 * 绑定 generation 与 runner 身份，拒绝两代混用。构造函数只计算路径，不创建文件。
 */
export type StorageGeneration = 'v1' | 'v2';

export const STORAGE_GENERATIONS: readonly StorageGeneration[] = ['v1', 'v2'];

export interface RunnerManifest {
  readonly version: 1;
  readonly layout: 'pi-subagents/runtime-manifest@1';
  readonly generation: StorageGeneration;
  readonly createdAt: string;
  readonly runner: { readonly entry: string; readonly sha256: string };
}

export type RuntimePathErrorCode = 'MIXED_GENERATION' | 'CORRUPT_MANIFEST' | 'INVALID_MANIFEST';

export class RuntimePathError extends Error {
  readonly code: RuntimePathErrorCode;

  constructor(code: RuntimePathErrorCode, message: string) {
    super(message);
    this.name = 'RuntimePathError';
    this.code = code;
  }
}

const SHA256 = /^[0-9a-f]{64}$/i;

function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function isValidEntry(entry: unknown): entry is string {
  return typeof entry === 'string'
    && entry.length > 0
    && !path.isAbsolute(entry)
    && !entry.split(/[\\/]/).includes('..');
}

export class RuntimePaths {
  readonly agentDir: string;
  readonly generation: StorageGeneration;
  readonly subagentsRoot: string;
  readonly runtimeRoot: string;
  readonly admissionsDir: string;
  readonly capacityDir: string;
  readonly runsIndex: string;
  readonly runsRoot: string;
  readonly quarantineRoot: string;
  readonly transactionLock: string;
  readonly worktreesRoot: string;
  readonly operationsRoot: string;
  readonly workspacesRoot: string;
  readonly claimsRoot: string;
  readonly controlRoot: string;
  readonly ownersRoot: string;
  readonly runnerManifest: string;

  constructor(agentDir: string, generation: StorageGeneration = 'v1') {
    if (!STORAGE_GENERATIONS.includes(generation)) throw new RuntimePathError('INVALID_MANIFEST', `unknown storage generation ${String(generation)}`);
    this.agentDir = agentDir;
    this.generation = generation;
    this.subagentsRoot = path.join(agentDir, 'subagents');
    this.runtimeRoot = generation === 'v2' ? path.join(this.subagentsRoot, 'runtime-v2') : path.join(this.subagentsRoot, 'runtime');
    this.admissionsDir = path.join(this.runtimeRoot, 'admissions');
    this.capacityDir = path.join(this.runtimeRoot, 'capacity');
    this.runsIndex = path.join(this.runtimeRoot, 'runs.json');
    this.runsRoot = generation === 'v2' ? path.join(this.runtimeRoot, 'runs') : path.join(this.subagentsRoot, 'runs');
    this.quarantineRoot = generation === 'v2' ? path.join(this.runtimeRoot, 'quarantine') : path.join(this.subagentsRoot, 'quarantine');
    this.transactionLock = path.join(this.runtimeRoot, 'transaction.lock');
    this.worktreesRoot = generation === 'v2' ? path.join(this.runtimeRoot, 'worktrees') : path.join(agentDir, 'worktrees');
    this.operationsRoot = path.join(this.runtimeRoot, 'operations');
    this.workspacesRoot = path.join(this.runtimeRoot, 'workspaces');
    this.claimsRoot = path.join(this.runtimeRoot, 'claims');
    this.controlRoot = path.join(this.runtimeRoot, 'control');
    this.ownersRoot = path.join(this.runtimeRoot, 'owners');
    this.runnerManifest = path.join(this.runtimeRoot, 'runner-manifest.json');
  }

  manifestPath(generation: StorageGeneration): string {
    return generation === 'v2'
      ? path.join(this.subagentsRoot, 'runtime-v2', 'runner-manifest.json')
      : path.join(this.subagentsRoot, 'runtime', 'runner-manifest.json');
  }

  private parseManifest(file: string): RunnerManifest {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new RuntimePathError('CORRUPT_MANIFEST', `runner manifest is not valid JSON: ${file}`);
    }
    const value = parsed as Partial<RunnerManifest> | null;
    if (typeof value !== 'object' || value === null) throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest must be an object');
    if (value.version !== 1 || value.layout !== 'pi-subagents/runtime-manifest@1') throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest version/layout is unsupported');
    if (value.generation !== 'v1' && value.generation !== 'v2') throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest generation is invalid');
    if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))) throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest createdAt is invalid');
    if (typeof value.runner !== 'object' || value.runner === null) throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest runner is missing');
    if (!isValidEntry(value.runner.entry)) throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest entry is invalid');
    if (typeof value.runner.sha256 !== 'string' || !SHA256.test(value.runner.sha256)) throw new RuntimePathError('CORRUPT_MANIFEST', 'runner manifest sha256 is invalid');
    return value as RunnerManifest;
  }

  /** 读取并严格校验当前代际 manifest；不存在返回 undefined，损坏/异代直接失败。 */
  readRunnerManifest(): RunnerManifest | undefined {
    if (!existsSync(this.runnerManifest)) return undefined;
    const manifest = this.parseManifest(this.runnerManifest);
    if (manifest.generation !== this.generation) {
      throw new RuntimePathError('MIXED_GENERATION', `runner manifest records ${manifest.generation}, expected ${this.generation}`);
    }
    return manifest;
  }

  /** 两代 manifest 同时存在或记录异代即视为混合布局，必须离线处理。 */
  assertCompatible(): void {
    const present = STORAGE_GENERATIONS
      .map((generation) => ({ generation, file: this.manifestPath(generation) }))
      .filter(({ file }) => existsSync(file));
    if (present.length > 1) throw new RuntimePathError('MIXED_GENERATION', 'both v1 and v2 runtime manifests exist');
    for (const entry of present) {
      const manifest = this.parseManifest(entry.file);
      if (manifest.generation !== this.generation) {
        throw new RuntimePathError('MIXED_GENERATION', `runtime manifest records ${manifest.generation}, expected ${this.generation}`);
      }
    }
  }

  /** 原子写入 runner manifest：temp + fsync + rename + dir fsync，权限 0700/0600。 */
  writeRunnerManifest(runner: { entry: string; sha256: string }, now = new Date()): RunnerManifest {
    if (!isValidEntry(runner.entry)) throw new RuntimePathError('INVALID_MANIFEST', 'runner entry must be a relative path without ..');
    if (!SHA256.test(runner.sha256)) throw new RuntimePathError('INVALID_MANIFEST', 'runner sha256 must be 64 hex characters');
    this.assertCompatible();
    const manifest: RunnerManifest = {
      version: 1,
      layout: 'pi-subagents/runtime-manifest@1',
      generation: this.generation,
      createdAt: now.toISOString(),
      runner: { entry: runner.entry, sha256: runner.sha256 },
    };
    mkdirSync(this.runtimeRoot, { recursive: true, mode: 0o700 });
    const temp = path.join(this.runtimeRoot, `.runner-manifest-${randomUUID()}.tmp`);
    try {
      const fd = openSync(temp, 'wx', 0o600);
      try {
        writeSync(fd, `${JSON.stringify(manifest, null, 2)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.runnerManifest);
      fsyncDir(this.runtimeRoot);
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // 临时文件可能已 rename 或未创建。
      }
      throw error;
    }
    return manifest;
  }
}
