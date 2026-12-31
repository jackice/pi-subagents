import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AgentRun } from '../runtime/subagent-service.ts';
import type { BackendResult } from '../runtime/subagent-service.ts';
import { StorageError, assertNotSymlink, assertSafeId, atomicWriteFile, ensurePrivateDir, fsyncDir } from './atomic.ts';
import { decideAdoptedTerminal, parseResultEnvelope } from '../runtime/result-envelope.ts';
import { freezeJsonClone } from '../runtime/run-policy.ts';
import { mergeModelInfo, normalizeModelInfo } from '../runtime/model-info.ts';
import { withRuntimeLockRetry } from '../runtime/lock.ts';

const TERMINAL_STATES: readonly AgentRun['state'][] = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function isTerminalState(state: AgentRun['state']): boolean {
  return TERMINAL_STATES.includes(state);
}

export type RunCommitStatus = 'committed' | 'current' | 'conflict';

export interface RunCommitReceipt {
  readonly status: RunCommitStatus;
  /** Authoritative snapshot after the transaction (disk state on conflict/current). */
  readonly run: AgentRun;
}

export interface CorruptionReport {
  /** 出问题的文件或目录 */
  path: string;
  reason: string;
  /** 被移动到隔离区后的路径（无法移动时不填） */
  quarantinedTo?: string;
}

export interface ReadonlyAttemptSnapshot {
  /** 所有通过 schema/身份校验的权威 attempt 记录；按 run/attempt 目录名稳定排序。 */
  readonly attempts: readonly AgentRun[];
  /** 无法读取或校验的记录；只读观察不移动这些文件。 */
  readonly corrupt: readonly CorruptionReport[];
}

/**
 * 运行元数据存储。
 *
 * - 权威记录：`<agentDir>/subagents/runs/<runId>/attempts/<attemptId>/run.json`（每 attempt 一个文件，原子写）
 * - `runs.json` 仅作兼容派生索引：写入失败不影响已提交事实，随时可从权威记录重建
 * - 读到损坏/不安全记录时移入 `subagents/quarantine/` 并报告，不静默丢失历史
 */
export class RunStore {
  readonly file: string;
  readonly runsRoot: string;
  readonly quarantineRoot: string;
  private readonly agentDir: string;
  private readonly cache = new Map<string, AgentRun>();
  private readonly corruptReports: CorruptionReport[] = [];
  private loaded = false;
  private resultsAdopted = false;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
    this.file = path.join(agentDir, 'subagents', 'runtime', 'runs.json');
    this.runsRoot = path.join(agentDir, 'subagents', 'runs');
    this.quarantineRoot = path.join(agentDir, 'subagents', 'quarantine');
    ensurePrivateDir(path.dirname(this.file));
    ensurePrivateDir(this.runsRoot);
  }

  get corrupt(): readonly CorruptionReport[] {
    this.ensureLoaded();
    return this.corruptReports;
  }

  /** 按 runId + attemptId 读取权威记录。 */
  get(runId: string, attemptId: string): AgentRun | undefined {
    assertSafeId(runId, 'runId');
    assertSafeId(attemptId, 'attemptId');
    this.ensureLoaded();
    this.ensureResultsAdopted();
    return this.cache.get(keyOf(runId, attemptId));
  }

  /** 当前 run 的最新 attempt（按 attempt 目录写入时间与 revision 判定）。 */
  getLatest(runId: string): AgentRun | undefined {
    assertSafeId(runId, 'runId');
    this.ensureLoaded();
    this.ensureResultsAdopted();
    return latestOf(this.attemptsOf(runId));
  }

  listAttempts(runId: string): AgentRun[] {
    assertSafeId(runId, 'runId');
    this.ensureLoaded();
    this.ensureResultsAdopted();
    return [...this.attemptsOf(runId)].sort((left, right) => compareAttempts(left, right));
  }

  /**
   * 只读观察快照：直接解析权威 attempt 记录，绝不触发隔离、结果采纳、索引写入或缓存修改。
   * 观察页面使用该接缝读取已授权历史；未授权记录由调用方按 scope 过滤。
   */
  readonlySnapshot(visible?: (attempt: AgentRun) => boolean): ReadonlyAttemptSnapshot {
    const attempts: AgentRun[] = [];
    const corrupt: CorruptionReport[] = [];
    if (!existsSync(this.runsRoot)) return { attempts, corrupt };
    let runDirs: string[];
    try {
      runDirs = readdirSync(this.runsRoot).sort();
    } catch (error) {
      corrupt.push({ path: this.runsRoot, reason: `unreadable runs root: ${describe(error)}` });
      return { attempts, corrupt };
    }
    for (const runDirName of runDirs) {
      const runDir = path.join(this.runsRoot, runDirName);
      if (!SAFE_ID.test(runDirName) || runDirName.includes('..')) {
        corrupt.push({ path: runDir, reason: 'unsafe run directory name' });
        continue;
      }
      if (!this.readableDirectory(runDir, 'run directory', corrupt)) continue;
      const attemptsRoot = path.join(runDir, 'attempts');
      if (!this.readableDirectory(attemptsRoot, 'attempts directory', corrupt)) continue;
      let attemptDirs: string[];
      try {
        attemptDirs = readdirSync(attemptsRoot).sort();
      } catch (error) {
        corrupt.push({ path: attemptsRoot, reason: `unreadable attempts: ${describe(error)}` });
        continue;
      }
      for (const attemptDirName of attemptDirs) {
        const attemptDir = path.join(attemptsRoot, attemptDirName);
        if (!SAFE_ID.test(attemptDirName) || attemptDirName.includes('..')) {
          corrupt.push({ path: attemptDir, reason: 'unsafe attempt directory name' });
          continue;
        }
        if (!this.readableDirectory(attemptDir, 'attempt directory', corrupt)) continue;
        const file = path.join(attemptDir, 'run.json');
        try {
          if (!existsSync(file)) throw new StorageError('attempt record is missing', 'CORRUPT_STATE');
          const info = lstatSync(file);
          if (info.isSymbolicLink() || !info.isFile()) throw new StorageError('attempt record must be a regular file', 'UNSAFE_PATH');
          const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
          if (!isRun(parsed)) throw new StorageError('attempt record does not match the run schema', 'CORRUPT_STATE');
          if (parsed.runId !== runDirName || parsed.attemptId !== attemptDirName) {
            throw new StorageError(`attempt record identity mismatch (${parsed.runId}/${parsed.attemptId})`, 'CORRUPT_STATE');
          }
          if (visible !== undefined && !visible(parsed)) continue;
          attempts.push(copyRun(parsed));
        } catch (error) {
          corrupt.push({ path: file, reason: describe(error) });
        }
      }
    }
    return { attempts, corrupt };
  }

  private readableDirectory(dir: string, label: string, corrupt: CorruptionReport[]): boolean {
    try {
      const info = lstatSync(dir);
      if (info.isSymbolicLink()) throw new StorageError(`${label} must not be a symlink`, 'UNSAFE_PATH');
      if (!info.isDirectory()) throw new StorageError(`${label} is not a directory`, 'CORRUPT_STATE');
      return true;
    } catch (error) {
      corrupt.push({ path: dir, reason: describe(error) });
      return false;
    }
  }

  /** 每个 run 的最新 attempt，按 queuedAt 倒序（同值以 runId 稳定排序）。 */
  list(visible?: (attempt: AgentRun) => boolean): AgentRun[] {
    this.ensureLoaded();
    this.ensureResultsAdopted();
    const latest = new Map<string, AgentRun>();
    for (const run of this.cache.values()) {
      if (visible !== undefined && !visible(run)) continue;
      const current = latest.get(run.runId);
      if (current === undefined || compareAttempts(current, run) < 0) latest.set(run.runId, run);
    }
    return [...latest.values()].sort((left, right) => right.queuedAt - left.queuedAt || left.runId.localeCompare(right.runId)).map(copyRun);
  }

  /**
   * Commit one attempt snapshot and return the authoritative post-transaction snapshot.
   * Ordinary writes are snapshot CAS transactions carrying their read revision; trusted terminal results
   * reduce the current authority while preserving authoritative resource references.
   */
  commit(run: AgentRun, options: { index?: boolean; expectedRevision?: number; trustedTerminal?: boolean } = {}): RunCommitReceipt {
    assertSafeId(run.runId, 'runId');
    assertSafeId(run.attemptId, 'attemptId');
    this.ensureLoaded();
    const key = keyOf(run.runId, run.attemptId);
    let receipt: RunCommitReceipt | undefined;
    // 跨进程：锁内重读权威记录再比较终态/revision，禁止用本进程旧缓存覆盖别人的终态。
    withRuntimeLockRetry(this.agentDir, () => {
      const disk = this.readAttemptFromDisk(run.runId, run.attemptId);
      const existing = disk ?? this.cache.get(key);
      const expected = options.expectedRevision;
      if (expected !== undefined) {
        if (existing === undefined ? expected !== 0 : existing.revision !== expected) {
          const current = existing ?? run;
          if (existing !== undefined) this.cache.set(key, copyRun(existing));
          receipt = { status: 'conflict', run: copyRun(current) };
          return;
        }
      }
      const resolved = resolvePersisted(existing, run, options.trustedTerminal === true);
      if (resolved.run === undefined) {
        const current = existing ?? run;
        this.cache.set(key, copyRun(current));
        receipt = { status: resolved.status, run: copyRun(current) };
        return;
      }
      const target = this.attemptFile(run.runId, run.attemptId);
      ensureRunDir(this.runsRoot, run.runId, run.attemptId);
      atomicWriteFile(target, JSON.stringify(resolved.run, null, 2));
      this.cache.set(key, copyRun(resolved.run));
      const after = this.adoptResultIfPresentLocked(run.runId, run.attemptId) ?? resolved.run;
      this.cache.set(key, copyRun(after));
      receipt = { status: 'committed', run: copyRun(after) };
    });
    // runs.json 是可重建的兼容索引；运行中的中间态不必每次 fsync，终结态再刷新。
    if (options.index !== false) this.writeIndexBestEffort();
    return receipt as RunCommitReceipt;
  }

  save(run: AgentRun, options: { index?: boolean; expectedRevision?: number; trustedTerminal?: boolean } = {}): AgentRun {
    return this.commit(run, options).run;
  }

  /** 直接读取权威文件（跳过缓存），供跨进程比较使用。 */
  private readAttemptFromDisk(runId: string, attemptId: string): AgentRun | undefined {
    const file = this.attemptFile(runId, attemptId);
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      return isRun(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  /** 从权威记录重建缓存；返回每个 run 的最新尝试。 */
  rebuild(): AgentRun[] {
    this.cache.clear();
    this.corruptReports.length = 0;
    this.loaded = false;
    this.resultsAdopted = false;
    this.ensureLoaded();
    this.writeIndexBestEffort();
    return this.list();
  }

  /** 当前处于某个状态的最新 attempt 数量（每 run 只算一次）。 */
  countByState(state: AgentRun['state']): number {
    // Cross-process count without triggering result adoption (safe inside runtime locks).
    this.ensureLoaded();
    this.refreshFromDisk();
    const latest = new Map<string, AgentRun>();
    for (const run of this.cache.values()) {
      const current = latest.get(run.runId);
      if (current === undefined || compareAttempts(current, run) < 0) latest.set(run.runId, run);
    }
    return [...latest.values()].filter((run) => run.state === state).length;
  }

  /** 用磁盘记录刷新缓存：只接受更新的 revision（终态保护由 revision 保证）。 */
  private refreshFromDisk(): void {
    if (!existsSync(this.runsRoot)) return;
    let runDirs: string[];
    try {
      runDirs = readdirSync(this.runsRoot);
    } catch {
      return;
    }
    for (const runDirName of runDirs) {
      const attemptsRoot = path.join(this.runsRoot, runDirName, 'attempts');
      let attemptDirs: string[];
      try {
        attemptDirs = readdirSync(attemptsRoot);
      } catch {
        continue;
      }
      for (const attemptDirName of attemptDirs) {
        const key = keyOf(runDirName, attemptDirName);
        const disk = this.readAttemptFromDisk(runDirName, attemptDirName);
        if (disk === undefined) continue;
        const cached = this.cache.get(key);
        const resolved = resolvePersisted(cached, disk);
        if (resolved.run !== undefined) this.cache.set(key, copyRun(resolved.run));
      }
    }
  }

  /** 只加载尚未缓存的 attempt 文件（不覆盖已缓存/已终态记录）。 */
  private loadNewAttempts(): void {
    if (!existsSync(this.runsRoot)) return;
    let runDirs: string[];
    try {
      runDirs = readdirSync(this.runsRoot);
    } catch {
      return;
    }
    for (const runDirName of runDirs) {
      const attemptsRoot = path.join(this.runsRoot, runDirName, 'attempts');
      let attemptDirs: string[];
      try {
        attemptDirs = readdirSync(attemptsRoot);
      } catch {
        continue;
      }
      for (const attemptDirName of attemptDirs) {
        if (this.cache.has(keyOf(runDirName, attemptDirName))) continue;
        this.loadAttempt(runDirName, attemptDirName);
      }
    }
  }

  /** 显式修复派生索引，返回是否写成功。 */
  writeIndex(): boolean {
    this.ensureLoaded();
    this.ensureResultsAdopted();
    return this.writeIndexBestEffort();
  }

  private ensureResultsAdopted(): void {
    if (this.resultsAdopted) return;
    // Keep the flag false on lock/IO failure so the next access retries instead of hiding a known stale cache.
    this.adoptStoredResults();
    this.resultsAdopted = true;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.runsRoot)) return;
    let runDirs: string[];
    try {
      runDirs = readdirSync(this.runsRoot);
    } catch (error) {
      this.corruptReports.push({ path: this.runsRoot, reason: `unreadable runs root: ${describe(error)}` });
      return;
    }
    for (const runDirName of runDirs.sort()) {
      const runDir = path.join(this.runsRoot, runDirName);
      if (!this.isSafeDirectory(runDir, 'run directory')) continue;
      let attemptDirs: string[];
      try {
        const attemptsRoot = path.join(runDir, 'attempts');
        if (!this.isSafeDirectory(attemptsRoot, 'attempts directory')) continue;
        attemptDirs = readdirSync(attemptsRoot);
      } catch (error) {
        this.corruptReports.push({ path: runDir, reason: `unreadable attempts: ${describe(error)}` });
        continue;
      }
      for (const attemptDirName of attemptDirs.sort()) {
        this.loadAttempt(runDirName, attemptDirName);
      }
    }
  }

  /** Adopt stored results through one locked, authoritative commit boundary per attempt. */
  private adoptStoredResults(): void {
    for (const run of [...this.cache.values()]) {
      if (isTerminalState(run.state) && run.cleanup === 'confirmed') continue;
      const resultPath = path.join(this.agentDir, 'subagents', 'runs', run.runId, 'attempts', run.attemptId, 'result.json');
      if (!existsSync(resultPath)) continue;
      withRuntimeLockRetry(this.agentDir, () => this.adoptResultIfPresentLocked(run.runId, run.attemptId));
    }
  }

  private loadAttempt(runId: string, attemptId: string): void {
    const file = this.attemptFile(runId, attemptId);
    if (!existsSync(file)) return;
    try {
      if (lstatSync(file).isSymbolicLink()) throw new StorageError('attempt record must not be a symlink', 'UNSAFE_PATH');
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!isRun(parsed)) throw new StorageError('attempt record does not match the run schema', 'CORRUPT_STATE');
      if (parsed.runId !== runId || parsed.attemptId !== attemptId) {
        throw new StorageError(`attempt record identity mismatch (${parsed.runId}/${parsed.attemptId})`, 'CORRUPT_STATE');
      }
      this.cache.set(keyOf(runId, attemptId), copyRun(parsed));
    } catch (error) {
      this.quarantine(file, runId, attemptId, describe(error));
    }
  }

  private isSafeDirectory(dir: string, label: string): boolean {
    try {
      assertNotSymlink(dir, label);
      if (!lstatSync(dir).isDirectory()) {
        this.corruptReports.push({ path: dir, reason: `${label} is not a directory` });
        return false;
      }
      return true;
    } catch (error) {
      this.corruptReports.push({ path: dir, reason: describe(error) });
      return false;
    }
  }

  private recordCorrupt(path: string, reason: string): void {
    if (this.corruptReports.some((report) => report.path === path && report.reason === reason)) return;
    this.corruptReports.push({ path, reason });
  }

  private readManifestNonce(manifestPath: string): string | undefined {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { nonce?: unknown };
      return typeof manifest.nonce === 'string' && manifest.nonce.length > 0 ? manifest.nonce : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Adopt result evidence only under the runtime lock, re-reading the authoritative run first.
   * Caller must already hold the runtime lock (save and adoptStoredResults wrap this call).
   */
  private adoptResultIfPresentLocked(runId: string, attemptId: string): AgentRun | undefined {
    const key = keyOf(runId, attemptId);
    const authoritative = this.readAttemptFromDisk(runId, attemptId);
    if (authoritative === undefined) return undefined;
    if (isTerminalState(authoritative.state) && authoritative.cleanup === 'confirmed') {
      this.cache.set(key, copyRun(authoritative));
      return copyRun(authoritative);
    }
    const resultPath = path.join(this.agentDir, 'subagents', 'runs', runId, 'attempts', attemptId, 'result.json');
    if (!existsSync(resultPath)) {
      this.cache.set(key, copyRun(authoritative));
      return copyRun(authoritative);
    }
    const manifestPath = path.join(this.agentDir, 'subagents', 'runs', runId, 'attempts', attemptId, 'manifest.json');
    const nonce = this.readManifestNonce(manifestPath);
    if (nonce === undefined) {
      this.recordCorrupt(resultPath, 'result exists without a verifiable manifest nonce');
      this.cache.set(key, copyRun(authoritative));
      return copyRun(authoritative);
    }
    let result: BackendResult;
    try {
      const parsed = parseResultEnvelope(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, {
        runId, attemptId, nonce,
        ...(authoritative.outputSchema === undefined ? {} : { outputSchema: authoritative.outputSchema }),
      });
      if (!parsed.ok) {
        this.recordCorrupt(resultPath, parsed.reason);
        this.cache.set(key, copyRun(authoritative));
        return copyRun(authoritative);
      }
      result = parsed.result;
    } catch (error) {
      this.recordCorrupt(resultPath, `unreadable result: ${error instanceof Error ? error.message : String(error)}`);
      this.cache.set(key, copyRun(authoritative));
      return copyRun(authoritative);
    }
    if (isTerminalState(authoritative.state)) {
      // Terminal state/output are immutable; only verified cleanup evidence may upgrade monotonically.
      if (authoritative.cleanup !== 'confirmed' && result.cleanup === 'confirmed') {
        const upgraded = copyRun(authoritative);
        upgraded.cleanup = 'confirmed';
        upgraded.revision = authoritative.revision + 1;
        this.cache.set(key, copyRun(upgraded));
        atomicWriteFile(this.attemptFile(runId, attemptId), JSON.stringify(upgraded, null, 2));
        return copyRun(upgraded);
      }
      this.cache.set(key, copyRun(authoritative));
      return copyRun(authoritative);
    }
    const decision = decideAdoptedTerminal(authoritative.state, result);
    const next = copyRun(authoritative);
    next.state = decision.state;
    if (decision.adoptResult) {
      next.output = result.output;
      next.structured = result.structured;
      next.error = result.error;
      next.sessionPath = result.sessionPath;
      if (result.modelInfo !== undefined) next.modelInfo = mergeModelInfo(next.modelInfo, result.modelInfo);
      if (result.observation !== undefined) next.observation = result.observation;
      next.usage = { completeness: 'partial', ...result.usage };
    }
    next.cleanup = result.cleanup ?? (decision.state === 'succeeded' ? 'confirmed' : 'unknown');
    next.endedAt = Date.now();
    next.revision = authoritative.revision + 1;
    const snapshot = copyRun(next);
    this.cache.set(key, snapshot);
    atomicWriteFile(this.attemptFile(runId, attemptId), JSON.stringify(snapshot, null, 2));
    return copyRun(snapshot);
  }

  private attemptsOf(runId: string): AgentRun[] {
    const found: AgentRun[] = [];
    for (const run of this.cache.values()) {
      if (run.runId === runId) found.push(run);
    }
    return found;
  }

  private writeIndexBestEffort(): boolean {
    try {
      const snapshot = this.list().map((run) => copyRun(run));
      atomicWriteFile(this.file, JSON.stringify(snapshot, null, 2));
      return true;
    } catch {
      // 派生索引失败不影响已提交事实；doctor/rebuild 可重建
      return false;
    }
  }

  private attemptFile(runId: string, attemptId: string): string {
    return path.join(this.runsRoot, runId, 'attempts', attemptId, 'run.json');
  }

  private quarantine(file: string, runId: string, attemptId: string, reason: string): void {
    const report: CorruptionReport = { path: file, reason };
    try {
      ensurePrivateDir(this.quarantineRoot);
      const target = path.join(this.quarantineRoot, `${runId}-${attemptId}-${Date.now()}-${randomUUID().slice(0, 8)}.json`);
      renameSync(file, target);
      report.quarantinedTo = target;
    } catch (error) {
      report.reason = `${reason}; quarantine failed: ${describe(error)}`;
    }
    this.corruptReports.push(report);
  }
}

function keyOf(runId: string, attemptId: string): string {
  return `${runId}\u0000${attemptId}`;
}

function copyRun(run: AgentRun): AgentRun {
  const {
    modelInfo: rawModelInfo,
    error: rawError,
    output: rawOutput,
    lastTool: rawLastTool,
    sessionPath: rawSessionPath,
    tools: rawTools,
    structured: rawStructured,
    ...rest
  } = run;
  const modelInfo = normalizeModelInfo(rawModelInfo);
  const tools = Array.isArray(rawTools) ? rawTools.filter((tool): tool is string => typeof tool === 'string') : [];
  return {
    ...rest,
    usage: { ...run.usage },
    tools,
    ...(typeof rawError === 'string' ? { error: rawError } : {}),
    ...(typeof rawOutput === 'string' ? { output: rawOutput } : {}),
    ...(typeof rawLastTool === 'string' ? { lastTool: rawLastTool } : {}),
    ...(typeof rawSessionPath === 'string' ? { sessionPath: rawSessionPath } : {}),
    ...(rawStructured === undefined ? {} : { structured: freezeJsonClone(rawStructured) }),
    ...(modelInfo === undefined ? {} : { modelInfo }),
  };
}

interface PersistedResolution {
  readonly status: RunCommitStatus;
  readonly run?: AgentRun;
}

/**
 * Single authoritative reducer for RunStore commits.
 * Terminal content is immutable; cancel intent cannot regress to running or succeed;
 * only verified cleanup evidence upgrades monotonically on an existing terminal record.
 */
function preserveAuthority(existing: AgentRun, merged: AgentRun): AgentRun {
  const next = copyRun(merged);
  if (existing.reservation !== undefined) next.reservation = { ...existing.reservation };
  if (existing.workspaceRef !== undefined) next.workspaceRef = { ...existing.workspaceRef };
  if (existing.workspaceClaimRef !== undefined) next.workspaceClaimRef = existing.workspaceClaimRef;
  if (existing.ownerGeneration !== undefined) next.ownerGeneration = existing.ownerGeneration;
  if (existing.lastTool !== undefined) next.lastTool = existing.lastTool;
  if (existing.sessionId !== undefined) next.sessionId = existing.sessionId;
  if (existing.branchId !== undefined) next.branchId = existing.branchId;
  // Preserve quota/resource identity fields from the authoritative record.
  next.queuedAt = existing.queuedAt;
  next.startedAt = existing.startedAt ?? next.startedAt;
  return next;
}

function resolvePersisted(existing: AgentRun | undefined, incoming: AgentRun, trustedTerminal = false): PersistedResolution {
  if (existing === undefined) return { status: 'committed', run: incoming };
  if (isTerminalState(existing.state)) {
    if (incoming.state !== existing.state) return { status: 'conflict' };
    if (incoming.revision < existing.revision) return { status: 'conflict' };
    if (existing.cleanup === 'confirmed') {
      const uncertainty = (incoming.error ?? '').includes('DURABILITY_UNCERTAIN');
      if (!uncertainty) return { status: 'current' };
      const marker: AgentRun = {
        ...existing,
        ...(incoming.error === undefined ? {} : { error: incoming.error }),
        revision: Math.max(existing.revision, incoming.revision),
      };
      if (marker.error === existing.error && marker.revision === existing.revision) return { status: 'current' };
      return { status: 'committed', run: marker };
    }
    if (incoming.cleanup === 'confirmed') {
      return { status: 'committed', run: { ...existing, cleanup: 'confirmed', revision: Math.max(existing.revision, incoming.revision) } };
    }
    const next: AgentRun = {
      ...existing,
      cleanup: incoming.cleanup,
      ...(incoming.error === undefined ? {} : { error: incoming.error }),
      revision: Math.max(existing.revision, incoming.revision),
    };
    if (next.cleanup === existing.cleanup && next.error === existing.error && next.revision === existing.revision) {
      return { status: 'current' };
    }
    return { status: 'committed', run: next };
  }
  if (!isTerminalState(incoming.state)) {
    if (existing.state === 'cancelling' && incoming.state !== 'cancelling') return { status: 'conflict' };
    if (incoming.revision < existing.revision) return { status: 'conflict' };
    if (incoming.revision === existing.revision) return { status: 'current' };
    return { status: 'committed', run: incoming };
  }
  if (!trustedTerminal) {
    // An untrusted terminal proposal must advance past the current authority revision;
    // equal or older snapshots (including stale recovery inference) are rejected by CAS.
    if (incoming.revision <= existing.revision) return { status: 'conflict' };
    if (existing.state === 'cancelling' && incoming.state === 'succeeded') {
      return { status: 'committed', run: preserveAuthority(existing, { ...incoming, state: 'cancelled', output: undefined, structured: undefined, error: undefined, revision: Math.max(existing.revision + 1, incoming.revision) }) };
    }
    return { status: 'committed', run: preserveAuthority(existing, { ...incoming, revision: Math.max(existing.revision + 1, incoming.revision) }) };
  }
  if (existing.state === 'cancelling' && incoming.state === 'succeeded') {
    const cancelled: AgentRun = {
      ...existing,
      state: 'cancelled',
      output: undefined,
      structured: undefined,
      error: undefined,
      cleanup: incoming.cleanup ?? 'unknown',
      endedAt: incoming.endedAt ?? Date.now(),
      revision: Math.max(existing.revision + 1, incoming.revision),
    };
    return { status: 'committed', run: preserveAuthority(existing, cancelled) };
  }
  return { status: 'committed', run: preserveAuthority(existing, { ...incoming, revision: Math.max(existing.revision + 1, incoming.revision) }) };
}

function compareAttempts(left: AgentRun, right: AgentRun): number {
  if (left.queuedAt !== right.queuedAt) return left.queuedAt - right.queuedAt;
  if (left.revision !== right.revision) return left.revision - right.revision;
  return left.attemptId.localeCompare(right.attemptId);
}

function latestOf(runs: AgentRun[]): AgentRun | undefined {
  let latest: AgentRun | undefined;
  for (const run of runs) {
    if (latest === undefined || compareAttempts(latest, run) < 0) latest = run;
  }
  return latest;
}

function ensureRunDir(runsRoot: string, runId: string, attemptId: string): void {
  const runDir = path.join(runsRoot, runId);
  if (existsSync(runDir)) assertNotSymlink(runDir, 'run directory');
  const attemptDir = path.join(runDir, 'attempts', attemptId);
  mkdirSync(attemptDir, { recursive: true, mode: 0o700 });
  assertNotSymlink(attemptDir, 'attempt directory');
}

function describe(error: unknown): string {
  if (error instanceof StorageError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function isRun(value: unknown): value is AgentRun {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
  return typeof record.runId === 'string' && SAFE_ID.test(record.runId) && !record.runId.includes('..')
    && typeof record.attemptId === 'string' && SAFE_ID.test(record.attemptId) && !record.attemptId.includes('..')
    && typeof record.agentId === 'string'
    && typeof record.task === 'string'
    && typeof record.cwd === 'string'
    && typeof record.state === 'string'
    && typeof record.queuedAt === 'number'
    && typeof record.revision === 'number'
    && typeof record.usage === 'object' && record.usage !== null
    && (record.cleanup === 'pending' || record.cleanup === 'confirmed' || record.cleanup === 'unknown');
}

// 供 index.ts 兼容：旧的临时文件命名（进程内写入残留）在启动时清理自己的文件。
export function cleanupOwnedTempFiles(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.includes(`.${process.pid}.`) || !name.endsWith('.tmp')) continue;
    try {
      unlinkSync(path.join(dir, name));
    } catch {
      // 忽略：不是本次可清理的文件
    }
  }
}
