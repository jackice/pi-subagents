import { existsSync, lstatSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { RunMode } from '../runtime/subagent-service.ts';
import { RuntimePaths, type StorageGeneration } from '../runtime/paths.ts';
import { StorageError, assertNotSymlink, assertSafeId, ensurePrivateDir, readJsonFile, writeOnceFile } from './atomic.ts';
import { withRuntimeLockRetry } from '../runtime/lock.ts';
import { OwnerError, OwnerStore } from './owner-store.ts';
import type { StagedInputDigest } from '../runtime/input-staging.ts';

/** 单批最大成员数（已签收 4）。 */
export const MAX_BATCH = 4;

const MODES: readonly RunMode[] = ['foreground', 'background'];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const GOAL_LIMIT_BYTES = 1024;
const SHA256 = /^[0-9a-f]{64}$/u;

export interface AdmissionMember {
  index: number;
  name?: string;
  agentId: string;
  runId: string;
  initialAttemptId: string;
  /** 重建快照（崩溃后不依赖内存 job 也能还原成员）。 */
  task: string;
  cwd: string;
  tools: readonly string[];
  /** H1-04：已暂存输入的私有路径。 */
  inputPaths?: readonly string[];
  inputDigests?: readonly StagedInputDigest[];
  /** H3 managed workspace 引用。 */
  workspaceRef?: { readonly workspaceId: string; readonly generation: number };
  access?: 'read' | 'write';
  /** SDD 节点关联（普通批次缺省）。 */
  nodeId?: string;
  /** 准入时冻结的角色绑定摘要。 */
  agentDigest?: string;
}

export interface AdmissionOwner {
  sessionId?: string;
  branchId?: string;
  parentEntryId?: string;
  toolCallId?: string;
}

/**
 * 一次批量准入的不可变记录。提交后不再改写：运行期状态只存在于 attempt 记录与执行结果证据中，
 * 因此 admission 是"已准入事实"的唯一权威，且重放可稳定判定。
 */
export interface AdmissionRecord {
  version: 1;
  admissionId: string;
  /** 提交幂等身份（H1-02 由稳定输入派生） */
  requestId: string;
  /** 规范化请求摘要（H1-02 填充） */
  requestDigest: string;
  /** 首次解析出的角色/工具/技能/模型/工作目录快照摘要（H2-03）；旧记录可缺省。 */
  resolvedDigest?: string;
  delegationId: string;
  goal: string;
  mode: RunMode;
  owner: AdmissionOwner;
  members: readonly AdmissionMember[];
  createdAt: number;
}

export interface CommitResult {
  record: AdmissionRecord;
  created: boolean;
}

export interface AdmissionCorruption {
  path: string;
  reason: string;
  quarantinedTo?: string;
}

export class AdmissionStore {
  readonly dir: string;
  readonly quarantineRoot: string;
  private readonly agentDir: string;
  private readonly memberCache = new Map<string, ReadonlyArray<{ runId: string; attemptId: string }>>();
  private readonly corruptReports: AdmissionCorruption[] = [];

  constructor(agentDir: string, generation: StorageGeneration = 'v1') {
    const paths = new RuntimePaths(agentDir, generation);
    this.agentDir = agentDir;
    this.dir = paths.admissionsDir;
    this.quarantineRoot = paths.quarantineRoot;
    ensurePrivateDir(this.dir);
  }

  /**
   * Atomic quota check + admission commit inside the shared runtime lock.
   * Pending committed admissions without a durable run record still occupy quota.
   */
  commitWithQuota(record: AdmissionRecord, quota: {
    limit: number;
    used: () => number;
    residentIds?: () => ReadonlySet<string>;
    ownerToken?: string;
    ownerGeneration?: number;
    ownerless?: boolean;
    localReadOnly?: boolean;
  }): CommitResult {
    return withRuntimeLockRetry(this.agentDir, () => {
      const ownerRef = record.owner.sessionId;
      if (ownerRef !== undefined) {
        const ownerStore = new OwnerStore(this.agentDir);
        const owner = ownerStore.read(ownerRef);
        if (owner !== undefined && owner.state !== 'active') {
          throw new StorageError(`owner ${ownerRef} is ${owner.state}; admission rejected`, owner.state === 'closed' ? 'OWNER_CLOSED' : 'OWNER_NOT_ACTIVE');
        }
        if (owner === undefined) {
          if (quota.ownerToken !== undefined) {
            throw new OwnerError('OWNER_TOKEN', `owner ${ownerRef} is absent; controllerToken cannot authorize admission`);
          }
          if (quota.ownerless !== true && quota.localReadOnly !== true) {
            throw new OwnerError('OWNER_TOKEN', `owner ${ownerRef} is absent; admission requires an explicit ownerless route`);
          }
        } else if (owner.state === 'active') {
          if (quota.ownerToken !== undefined) {
            if (!ownerStore.authenticate(ownerRef, quota.ownerToken)) {
              throw new OwnerError('OWNER_TOKEN', `active owner ${ownerRef} requires a matching controllerToken for admission`);
            }
            if (quota.ownerGeneration !== undefined && owner.generation !== quota.ownerGeneration) {
              throw new OwnerError('OWNER_TOKEN', `owner ${ownerRef} generation changed during admission`);
            }
          } else if (quota.localReadOnly === true && record.members.every((member) => member.access !== 'write')) {
            // Explicit trusted local Task route: active owner blocks mutation, not read-only admission.
          } else {
            throw new OwnerError('OWNER_TOKEN', `active owner ${ownerRef} requires a matching controllerToken for admission`);
          }
        }
      }
      const resident = quota.residentIds?.() ?? new Set<string>();
      let unmaterialized = 0;
      for (const member of this.pendingMemberRefs()) {
        if (resident.has(`${member.runId}/${member.attemptId}`)) continue;
        if (this.hasRunRecord(member.runId, member.attemptId)) continue;
        unmaterialized += 1;
      }
      if (quota.used() + unmaterialized + record.members.length > quota.limit) {
        throw new StorageError('subagent queue is full', 'QUEUE_FULL');
      }
      return this.commit(record);
    });
  }

  private pendingMemberRefs(): Array<{ runId: string; attemptId: string }> {
    const refs: Array<{ runId: string; attemptId: string }> = [];
    for (const name of this.listNames()) {
      if (!name.endsWith('.json')) continue;
      const admissionId = name.slice(0, -'.json'.length);
      let cached = this.memberCache.get(admissionId);
      if (cached === undefined) {
        const record = this.read(admissionId);
        if (record === undefined) continue;
        cached = record.members.map((member) => ({ runId: member.runId, attemptId: member.initialAttemptId }));
        this.memberCache.set(admissionId, cached);
      }
      for (const ref of cached) refs.push(ref);
    }
    return refs;
  }

  private hasRunRecord(runId: string, attemptId: string): boolean {
    if (!SAFE_ID.test(runId) || !SAFE_ID.test(attemptId) || runId.includes('..') || attemptId.includes('..')) return false;
    // RunStore always persists attempts under <agentDir>/subagents/runs regardless of runtime generation.
    return existsSync(path.join(this.agentDir, 'subagents', 'runs', runId, 'attempts', attemptId, 'run.json'));
  }

  get corrupt(): readonly AdmissionCorruption[] {
    return this.corruptReports;
  }

  /**
   * 提交准入记录（write-once）。
   * - 首次提交：created=true
   * - 相同 admissionId + 相同内容：created=false，返回已提交记录（重放幂等）
   * - 相同 admissionId + 不同内容：ADMISSION_CONFLICT
   */
  commit(record: AdmissionRecord): CommitResult {
    validateAdmission(record);
    const file = this.fileOf(record.admissionId);
    const payload = `${JSON.stringify(record, null, 2)}\n`;
    if (writeOnceFile(file, payload)) return { record: cloneRecord(record), created: true };
    const existing = this.read(record.admissionId);
    if (existing === undefined) {
      throw new StorageError(`admission exists but is unreadable: ${record.admissionId}`, 'ADMISSION_UNREADABLE');
    }
    if (!sameAdmission(existing, record)) {
      throw new StorageError(`ADMISSION_CONFLICT: admission ${record.admissionId} already committed with a different request`, 'ADMISSION_CONFLICT');
    }
    return { record: existing, created: false };
  }

  read(admissionId: string): AdmissionRecord | undefined {
    assertSafeId(admissionId, 'admissionId');
    const file = this.fileOf(admissionId);
    if (!existsSync(file)) return undefined;
    try {
      if (lstatSync(file).isSymbolicLink()) throw new StorageError('admission must not be a symlink', 'UNSAFE_PATH');
      const parsed = readJsonFile(file) as unknown;
      if (!isAdmission(parsed)) throw new StorageError('admission does not match schema', 'CORRUPT_STATE');
      if (parsed.admissionId !== admissionId) throw new StorageError('admission id mismatch', 'CORRUPT_STATE');
      return parsed;
    } catch (error) {
      this.quarantine(file, admissionId, describe(error));
      return undefined;
    }
  }

  listBySession(sessionId: string): AdmissionRecord[] {
    const found: AdmissionRecord[] = [];
    for (const name of this.listNames()) {
      const admissionId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : undefined;
      if (admissionId === undefined) continue;
      const record = this.read(admissionId);
      if (record === undefined) continue;
      if (record.owner.sessionId === sessionId) found.push(record);
    }
    return found.sort((left, right) => left.createdAt - right.createdAt || left.admissionId.localeCompare(right.admissionId));
  }

  /** 重放查证：按稳定 requestId 找已提交准入（幂等索引从 admission 重建，不新增数据库）。 */
  findByRequest(requestId: string): AdmissionRecord[] {
    const found: AdmissionRecord[] = [];
    for (const name of this.listNames()) {
      const admissionId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : undefined;
      if (admissionId === undefined) continue;
      const record = this.read(admissionId);
      if (record !== undefined && record.requestId === requestId) found.push(record);
    }
    return found.sort((left, right) => left.createdAt - right.createdAt || left.admissionId.localeCompare(right.admissionId));
  }

  listAll(): AdmissionRecord[] {
    const found: AdmissionRecord[] = [];
    for (const name of this.listNames()) {
      const admissionId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : undefined;
      if (admissionId === undefined) continue;
      const record = this.read(admissionId);
      if (record !== undefined) found.push(record);
    }
    return found.sort((left, right) => left.createdAt - right.createdAt || left.admissionId.localeCompare(right.admissionId));
  }

  private listNames(): string[] {
    try {
      assertNotSymlink(this.dir, 'admissions directory');
      return readdirSync(this.dir).filter((name) => !name.endsWith('.tmp')).sort();
    } catch {
      return [];
    }
  }

  private fileOf(admissionId: string): string {
    return path.join(this.dir, `${admissionId}.json`);
  }

  private quarantine(file: string, admissionId: string, reason: string): void {
    const report: AdmissionCorruption = { path: file, reason };
    try {
      ensurePrivateDir(this.quarantineRoot);
      const target = path.join(this.quarantineRoot, `admission-${admissionId}-${Date.now()}-${randomUUID().slice(0, 8)}.json`);
      renameSync(file, target);
      report.quarantinedTo = target;
    } catch (error) {
      report.reason = `${reason}; quarantine failed: ${describe(error)}`;
    }
    this.corruptReports.push(report);
  }
}

/** 准入前校验：结构、ID、成员顺序、大小上限。任何失败都不得写盘或启动任务。 */
export function validateAdmission(record: AdmissionRecord): void {
  const invalid = (message: string): never => {
    throw new StorageError(`INVALID_ADMISSION: ${message}`, 'INVALID_ADMISSION');
  };
  if (record.version !== 1) invalid(`unsupported version ${String(record.version)}`);
  safeId(record.admissionId, 'admissionId', invalid);
  safeId(record.delegationId, 'delegationId', invalid);
  if (typeof record.requestId !== 'string' || record.requestId.length === 0) invalid('requestId is required');
  if (typeof record.requestDigest !== 'string' || record.requestDigest.length === 0) invalid('requestDigest is required');
  if (record.resolvedDigest !== undefined && !/^[0-9a-f]{64}$/u.test(record.resolvedDigest)) invalid('resolvedDigest must be sha256');
  if (typeof record.goal !== 'string' || record.goal.length === 0) invalid('goal is required');
  if (Buffer.byteLength(record.goal, 'utf8') > GOAL_LIMIT_BYTES) invalid(`goal exceeds ${GOAL_LIMIT_BYTES} bytes`);
  if (!MODES.includes(record.mode)) invalid(`unsupported mode ${String(record.mode)}`);
  if (!Number.isFinite(record.createdAt)) invalid('createdAt must be a number');
  if (record.members.length === 0) invalid('at least one member is required');
  if (record.members.length > MAX_BATCH) invalid(`at most ${MAX_BATCH} members are allowed`);
  const runIds = new Set<string>();
  record.members.forEach((member, position) => {
    if (member.index !== position) invalid(`member index must be contiguous from 0 (got ${String(member.index)} at position ${position})`);
    safeId(member.agentId, 'agentId', invalid);
    safeId(member.runId, 'runId', invalid);
    safeId(member.initialAttemptId, 'initialAttemptId', invalid);
    if (member.name !== undefined && Buffer.byteLength(member.name, 'utf8') > 80) invalid('member name exceeds 80 bytes');
    if (member.nodeId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(member.nodeId)) invalid(`unsafe nodeId ${member.nodeId}`);
    if (member.agentDigest !== undefined && !/^[0-9a-f]{64}$/u.test(member.agentDigest)) invalid(`member ${member.index} agentDigest must be sha256`);
    if (typeof member.task !== 'string' || member.task.trim().length === 0) invalid(`member ${member.index} task is required`);
    if (Buffer.byteLength(member.task, 'utf8') > 64 * 1024) invalid(`member ${member.index} task exceeds 64 KiB`);
    if (typeof member.cwd !== 'string' || !path.isAbsolute(member.cwd)) invalid(`member ${member.index} cwd must be absolute`);
    if (!Array.isArray(member.tools)) invalid(`member ${member.index} tools must be an array`);
    if (member.inputPaths !== undefined && (!Array.isArray(member.inputPaths) || member.inputPaths.some((item) => typeof item !== 'string' || !path.isAbsolute(item)))) invalid(`member ${member.index} inputPaths must be absolute paths`);
    if (member.inputDigests !== undefined) {
      if (!Array.isArray(member.inputDigests)) invalid(`member ${member.index} inputDigests must be an array`);
      if (member.inputPaths === undefined || member.inputDigests.length !== member.inputPaths.length) invalid(`member ${member.index} inputDigests must match inputPaths`);
      member.inputDigests.forEach((item, digestIndex) => {
        const expectedPath = member.inputPaths?.[digestIndex];
        if (item === null || typeof item !== 'object') invalid(`member ${member.index} input digest must be an object`);
        if (!path.isAbsolute(item.path) || item.path !== expectedPath) invalid(`member ${member.index} input digest path mismatch`);
        if (typeof item.sha256 !== 'string' || !SHA256.test(item.sha256)) invalid(`member ${member.index} input digest sha256 is invalid`);
        if (!Number.isInteger(item.files) || item.files < 0) invalid(`member ${member.index} input digest files is invalid`);
        if (item.kind !== 'file' && item.kind !== 'directory') invalid(`member ${member.index} input digest kind is invalid`);
      });
    }
    if (member.access !== undefined && member.access !== 'read' && member.access !== 'write') invalid(`member ${member.index} access must be read or write`);
    if (member.workspaceRef !== undefined) {
      if (typeof member.workspaceRef.workspaceId !== 'string' || member.workspaceRef.workspaceId.length === 0) invalid(`member ${member.index} workspaceId is required`);
      if (!Number.isInteger(member.workspaceRef.generation) || member.workspaceRef.generation < 1) invalid(`member ${member.index} workspace generation must be positive`);
    }
    if (runIds.has(member.runId)) invalid(`duplicate runId ${member.runId}`);
    runIds.add(member.runId);
  });
}

function safeId(id: string, label: string, invalid: (message: string) => never): void {
  try {
    assertSafeId(id, label);
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error));
  }
}

function sameAdmission(left: AdmissionRecord, right: AdmissionRecord): boolean {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function canonical(record: AdmissionRecord): unknown {
  return {
    version: record.version,
    admissionId: record.admissionId,
    requestId: record.requestId,
    requestDigest: record.requestDigest,
    resolvedDigest: record.resolvedDigest,
    delegationId: record.delegationId,
    goal: record.goal,
    mode: record.mode,
    owner: { sessionId: record.owner.sessionId, branchId: record.owner.branchId, parentEntryId: record.owner.parentEntryId, toolCallId: record.owner.toolCallId },
    members: record.members.map((member) => ({ index: member.index, name: member.name, agentId: member.agentId, runId: member.runId, initialAttemptId: member.initialAttemptId, task: member.task, cwd: member.cwd, tools: [...member.tools], inputPaths: member.inputPaths === undefined ? undefined : [...member.inputPaths], inputDigests: member.inputDigests === undefined ? undefined : member.inputDigests.map((item) => ({ ...item })), workspaceRef: member.workspaceRef, access: member.access, nodeId: member.nodeId, agentDigest: member.agentDigest })),
    createdAt: record.createdAt,
  };
}

function cloneRecord(record: AdmissionRecord): AdmissionRecord {
  return { ...record, owner: { ...record.owner }, members: record.members.map((member) => ({ ...member })) };
}

function isAdmission(value: unknown): value is AdmissionRecord {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return false;
  if (typeof record.admissionId !== 'string' || typeof record.delegationId !== 'string') return false;
  if (typeof record.requestId !== 'string' || typeof record.requestDigest !== 'string') return false;
  if (typeof record.goal !== 'string' || typeof record.mode !== 'string') return false;
  if (typeof record.createdAt !== 'number') return false;
  if (record.owner === null || typeof record.owner !== 'object') return false;
  if (!Array.isArray(record.members) || record.members.length === 0) return false;
  return record.members.every((member) => member !== null && typeof member === 'object'
    && typeof (member as AdmissionMember).index === 'number'
    && typeof (member as AdmissionMember).agentId === 'string'
    && typeof (member as AdmissionMember).runId === 'string'
    && typeof (member as AdmissionMember).initialAttemptId === 'string'
    && typeof (member as AdmissionMember).task === 'string'
    && typeof (member as AdmissionMember).cwd === 'string'
    && Array.isArray((member as AdmissionMember).tools)
    && ((member as AdmissionMember).inputPaths === undefined || Array.isArray((member as AdmissionMember).inputPaths)));
}

function describe(error: unknown): string {
  if (error instanceof StorageError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}
