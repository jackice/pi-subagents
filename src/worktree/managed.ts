import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { RuntimePaths } from '../runtime/paths.ts';
import { withRuntimeLockRetry } from '../runtime/lock.ts';
import { canonicalJson, digestOf, TASK_NAMESPACE, uuidV5 } from '../runtime/identity.ts';
import { atomicWriteFile, ensurePrivateDir, writeOnceFile } from '../storage/atomic.ts';

export type WorkspaceState = 'creating' | 'ready' | 'closed';
export type AccessMode = 'read' | 'write';

export interface WorkspaceRef {
  readonly workspaceId: string;
  readonly generation: number;
}

export interface WorkspaceRecord {
  readonly version: 1;
  readonly workspaceId: string;
  readonly generation: number;
  readonly ownerRef: string;
  readonly repoCommonDir: string;
  readonly canonicalRoot: string;
  readonly baseOid: string;
  state: WorkspaceState;
  readonly creationOperation: string;
  readonly createdAt: number;
  updatedAt: number;
}

export interface AccessClaim {
  readonly version: 1;
  readonly claimRef: string;
  readonly workspaceId: string;
  readonly workspaceGeneration: number;
  readonly access: AccessMode;
  readonly ownerRef: string;
  readonly controllerGeneration: number;
  readonly subjectRef?: string;
  readonly operationId: string;
  readonly tokenHash: string;
  state: 'active' | 'released';
  readonly acquiredAt: number;
  releasedAt?: number;
  releaseOperationId?: string;
}

export type WorkspaceErrorCode =
  | 'INVALID_WORKSPACE'
  | 'WORKSPACE_NOT_FOUND'
  | 'WORKSPACE_BASE_INVALID'
  | 'WORKSPACE_OPEN_FAILED'
  | 'WORKSPACE_FORBIDDEN'
  | 'WORKSPACE_CLOSED'
  | 'GENERATION_MISMATCH'
  | 'CLAIM_CONFLICT'
  | 'CLAIM_TOKEN'
  | 'WORKSPACE_DIRTY'
  | 'WORKSPACE_CLAIMED'
  | 'CLOSE_FAILED'
  | 'CORRUPT_WORKSPACE'
  | 'RECOVERY_UNPROVEN';

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SHA256 = /^[0-9a-f]{40,64}$/iu;

function safeId(value: string, what: string): void {
  if (!SAFE_ID.test(value) || value.includes('..')) throw new WorkspaceError('INVALID_WORKSPACE', `unsafe ${what}: ${JSON.stringify(value)}`);
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class ManagedWorkspaces {
  readonly agentDir: string;
  readonly repoRoot: string;
  readonly paths: RuntimePaths;
  readonly commonDir: string;
  readonly topLevel: string;

  constructor(input: { agentDir: string; repoRoot: string }) {
    this.agentDir = input.agentDir;
    this.repoRoot = realpathSync(input.repoRoot);
    this.paths = new RuntimePaths(input.agentDir, 'v2');
    this.commonDir = realpathSync(path.resolve(this.repoRoot, git(this.repoRoot, ['rev-parse', '--git-common-dir']).trim()));
    this.topLevel = realpathSync(git(this.repoRoot, ['rev-parse', '--show-toplevel']).trim());
    if (this.topLevel !== this.repoRoot) throw new WorkspaceError('INVALID_WORKSPACE', 'repoRoot must be the canonical top-level worktree');
  }

  open(input: { operationId: string; ownerRef: string; baseOid: string }, options: { authorize?: () => void } = {}): { record: WorkspaceRecord; created: boolean } {
    safeId(input.operationId, 'operationId');
    safeId(input.ownerRef, 'ownerRef');
    if (!SHA256.test(input.baseOid)) throw new WorkspaceError('WORKSPACE_BASE_INVALID', 'baseOid must be a Git commit');
    try {
      git(this.repoRoot, ['cat-file', '-e', `${input.baseOid}^{commit}`]);
    } catch {
      throw new WorkspaceError('WORKSPACE_BASE_INVALID', `baseOid is not a commit: ${input.baseOid}`);
    }
    // 操作身份只由 owner+operation 决定；baseOid 是冲突摘要，不产生第二个身份。
    const workspaceId = uuidV5(TASK_NAMESPACE, canonicalJson(['managed-workspace/v2', this.commonDir, this.topLevel, input.ownerRef, input.operationId]));
    const root = path.join(this.paths.worktreesRoot, workspaceId);
    const existing = withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const current = this.readRecord(workspaceId);
      if (current !== undefined) {
        if (current.creationOperation !== input.operationId || current.ownerRef !== input.ownerRef) {
          throw new WorkspaceError('CLAIM_CONFLICT', `workspace ${workspaceId} was created from a different operation`);
        }
        if (current.baseOid !== input.baseOid) {
          throw new WorkspaceError('CLAIM_CONFLICT', `workspace ${workspaceId} was opened with a different baseOid`);
        }
        return current;
      }
      const intent: WorkspaceRecord = {
        version: 1,
        workspaceId,
        generation: 1,
        ownerRef: input.ownerRef,
        repoCommonDir: this.commonDir,
        canonicalRoot: root,
        baseOid: input.baseOid,
        state: 'creating',
        creationOperation: input.operationId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.writeRecord(intent);
      return undefined;
    });
    const listed = (target: string): boolean => git(this.repoRoot, ['worktree', 'list', '--porcelain']).includes(target);
    if (existing !== undefined && existing.state === 'ready') {
      if (!existsSync(existing.canonicalRoot) || !listed(existing.canonicalRoot)) {
        throw new WorkspaceError('WORKSPACE_OPEN_FAILED', `workspace root is missing or not registered: ${existing.canonicalRoot}`);
      }
      return { record: existing, created: false };
    }
    if (existing !== undefined && existing.state === 'closed') {
      throw new WorkspaceError('WORKSPACE_CLOSED', `workspace ${workspaceId} is closed; open a new operation`);
    }

    if (!listed(root)) {
      if (existsSync(root) && readdirSync(root).length > 0) throw new WorkspaceError('WORKSPACE_OPEN_FAILED', `workspace path exists but is not a registered worktree: ${root}`);
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
      try {
        ensurePrivateDir(this.paths.worktreesRoot);
        git(this.repoRoot, ['worktree', 'add', '--detach', root, input.baseOid]);
      } catch {
        if (!listed(root)) throw new WorkspaceError('WORKSPACE_OPEN_FAILED', `git worktree add failed for ${root}`);
      }
    }
    const record = withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const current = this.readRecord(workspaceId);
      if (current === undefined) throw new WorkspaceError('CORRUPT_WORKSPACE', 'workspace intent disappeared');
      const canonical = realpathSync(root);
      const managedRoot = realpathSync(this.paths.worktreesRoot);
      if (path.relative(managedRoot, canonical).startsWith('..')) throw new WorkspaceError('INVALID_WORKSPACE', 'workspace escaped the managed root');
      const ready: WorkspaceRecord = { ...current, canonicalRoot: canonical, state: 'ready', updatedAt: Date.now() };
      this.writeRecord(ready);
      return ready;
    });
    return { record, created: true };
  }

  inspect(ref: WorkspaceRef, ownerRef?: string): { record: WorkspaceRecord; claims: AccessClaim[] } {
    const record = this.readRecord(ref.workspaceId);
    if (record === undefined) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace not found: ${ref.workspaceId}`);
    if (record.generation !== ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', `workspace generation ${record.generation} != ${ref.generation}`);
    if (ownerRef !== undefined && record.ownerRef !== ownerRef) {
      throw new WorkspaceError('WORKSPACE_FORBIDDEN', `workspace ${ref.workspaceId} belongs to another owner`);
    }
    return { record, claims: this.listClaims(ref.workspaceId) };
  }

  acquireAccess(input: {
    operationId: string;
    ref: WorkspaceRef;
    access: AccessMode;
    ownerRef: string;
    controllerGeneration: number;
    subjectRef?: string;
  }, options: { authorize?: () => void } = {}): { claim: AccessClaim; token: string } {
    safeId(input.operationId, 'operationId');
    safeId(input.ownerRef, 'ownerRef');
    const digest = digestOf({
      kind: 'claim', workspaceId: input.ref.workspaceId, generation: input.ref.generation, ownerRef: input.ownerRef,
      operationId: input.operationId, access: input.access, controllerGeneration: input.controllerGeneration,
      subjectRef: input.subjectRef ?? null,
    });
    const opKey = createHash('sha256').update(`claim\0${input.ownerRef}\0${input.operationId}`).digest('hex');
    return withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const record = this.readRecord(input.ref.workspaceId);
      if (record === undefined) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace not found: ${input.ref.workspaceId}`);
      if (record.ownerRef !== input.ownerRef) throw new WorkspaceError('WORKSPACE_FORBIDDEN', `workspace ${input.ref.workspaceId} belongs to another owner`);
      if (record.state !== 'ready') throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace is ${record.state}`);
      if (record.generation !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', `workspace generation ${record.generation} != ${input.ref.generation}`);
      // A committed release intent wins over any claim replay: never rotate the token or grant access while release is pending.
      const pendingRelease = this.hasPendingReleaseIntent(input.ref.workspaceId);
      if (pendingRelease) throw new WorkspaceError('CLAIM_CONFLICT', 'workspace has a pending release intent; replay the release operation first');
      const prior = this.readClaimOperation(input.ref.workspaceId, 'claim', opKey);
      if (prior !== undefined) {
        if (prior.requestDigest !== digest) throw new WorkspaceError('CLAIM_CONFLICT', `operation ${input.operationId} was recorded with different claim parameters`);
        const claim = this.listClaims(input.ref.workspaceId).find((entry) => entry.claimRef === prior.claimRef);
        if (claim === undefined) throw new WorkspaceError('CORRUPT_WORKSPACE', `claim operation ${input.operationId} references a missing claim`);
        if (claim.state !== 'active') throw new WorkspaceError('CLAIM_CONFLICT', `claim operation ${input.operationId} was already released; use a new operationId`);
        const token = randomUUID();
        const next = { ...claim, tokenHash: hashToken(token) };
        this.writeClaim(next);
        return { claim: next, token };
      }
      const active = this.listClaims(input.ref.workspaceId).filter((claim) => claim.state === 'active');
      const legacyClaim = active.find((claim) => claim.operationId === input.operationId && claim.ownerRef === input.ownerRef);
      if (legacyClaim !== undefined) {
        if (legacyClaim.access !== input.access || legacyClaim.controllerGeneration !== input.controllerGeneration || (legacyClaim.subjectRef ?? null) !== (input.subjectRef ?? null)) {
          throw new WorkspaceError('CLAIM_CONFLICT', `operation ${input.operationId} already owns a different claim`);
        }
        this.writeClaimOperation(input.ref.workspaceId, 'claim', opKey, input.operationId, digest, legacyClaim.claimRef);
        const token = randomUUID();
        const next = { ...legacyClaim, tokenHash: hashToken(token) };
        this.writeClaim(next);
        return { claim: next, token };
      }
      const priorOperation = this.listClaims(input.ref.workspaceId).find((claim) => claim.operationId === input.operationId && claim.ownerRef === input.ownerRef);
      if (priorOperation !== undefined) {
        if (priorOperation.state === 'released') throw new WorkspaceError('CLAIM_CONFLICT', `claim operation ${input.operationId} was already released; use a new operationId`);
        if (priorOperation.access !== input.access || priorOperation.controllerGeneration !== input.controllerGeneration || (priorOperation.subjectRef ?? null) !== (input.subjectRef ?? null)) {
          throw new WorkspaceError('CLAIM_CONFLICT', `operation ${input.operationId} already owns a different claim`);
        }
      }
      if (input.access === 'write' && active.length > 0) throw new WorkspaceError('CLAIM_CONFLICT', 'write access requires an exclusive workspace');
      if (input.access === 'read' && active.some((claim) => claim.access === 'write')) throw new WorkspaceError('CLAIM_CONFLICT', 'workspace has an active writer');
      const token = randomUUID();
      const claim: AccessClaim = {
        version: 1,
        claimRef: randomUUID(),
        workspaceId: record.workspaceId,
        workspaceGeneration: record.generation,
        access: input.access,
        ownerRef: input.ownerRef,
        controllerGeneration: input.controllerGeneration,
        ...(input.subjectRef === undefined ? {} : { subjectRef: input.subjectRef }),
        operationId: input.operationId,
        tokenHash: hashToken(token),
        state: 'active',
        acquiredAt: Date.now(),
      };
      this.writeClaim(claim);
      this.writeClaimOperation(input.ref.workspaceId, 'claim', opKey, input.operationId, digest, claim.claimRef);
      return { claim, token };
    });
  }

  releaseAccess(input: { operationId: string; ref: WorkspaceRef; claimToken: string; ownerRef?: string }, options: { authorize?: () => void } = {}): AccessClaim {
    safeId(input.operationId, 'operationId');
    const tokenHash = hashToken(input.claimToken);
    const digest = digestOf({
      kind: 'release', workspaceId: input.ref.workspaceId, generation: input.ref.generation,
      ownerRef: input.ownerRef ?? null, operationId: input.operationId, claimTokenHash: tokenHash,
    });
    const opKey = createHash('sha256').update(`release\0${input.operationId}`).digest('hex');
    return withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const record = this.readRecord(input.ref.workspaceId);
      if (record === undefined) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace not found: ${input.ref.workspaceId}`);
      if (record.generation !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', `workspace generation ${record.generation} != ${input.ref.generation}`);
      if (input.ownerRef !== undefined && record.ownerRef !== input.ownerRef) throw new WorkspaceError('WORKSPACE_FORBIDDEN', `workspace ${input.ref.workspaceId} belongs to another owner`);
      const allClaims = this.listClaims(input.ref.workspaceId);
      const prior = this.readClaimOperation(input.ref.workspaceId, 'release', opKey);
      if (prior !== undefined) {
        if (prior.requestDigest !== digest) throw new WorkspaceError('CLAIM_CONFLICT', `release operation ${input.operationId} was recorded with different parameters`);
        const claim = allClaims.find((entry) => entry.claimRef === prior.claimRef);
        if (claim === undefined) throw new WorkspaceError('CORRUPT_WORKSPACE', `release operation ${input.operationId} references a missing claim`);
        if (claim.state === 'active') {
          // Crash after intent write but before claim transition: finish the idempotent release.
          if (claim.tokenHash !== tokenHash) throw new WorkspaceError('CLAIM_TOKEN', 'claim token does not match the recorded release intent');
          const completed: AccessClaim = { ...claim, state: 'released', releasedAt: Date.now(), releaseOperationId: input.operationId };
          this.writeClaim(completed);
          return completed;
        }
        return claim;
      }
      const active = allClaims.filter((claim) => claim.state === 'active');
      const claim = active.find((candidate) => candidate.tokenHash === tokenHash);
      if (claim === undefined) {
        // Crash prefix where the release receipt was not written yet: a matching released token is historical success.
        const historical = allClaims.find((candidate) => candidate.state === 'released' && candidate.tokenHash === tokenHash && candidate.releaseOperationId === input.operationId);
        if (historical === undefined) throw new WorkspaceError('CLAIM_TOKEN', 'claim token does not match an active claim');
        if (historical.workspaceGeneration !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', 'claim belongs to another workspace generation');
        this.writeClaimOperation(input.ref.workspaceId, 'release', opKey, input.operationId, digest, historical.claimRef);
        return historical;
      }
      if (claim.workspaceGeneration !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', 'claim belongs to another workspace generation');
      // Write-ahead intent before mutating the claim so every crash prefix converges on replay.
      this.writeClaimOperation(input.ref.workspaceId, 'release', opKey, input.operationId, digest, claim.claimRef);
      const released: AccessClaim = { ...claim, state: 'released', releasedAt: Date.now(), releaseOperationId: input.operationId };
      this.writeClaim(released);
      return released;
    });
  }

  /**
   * 仅收尾恢复：必须同时匹配 owner、claimRef、绑定 attempt 与终态清理证据；
   * 不接受单一布尔值释放仍在执行的 writer。
   */
  recoverClaim(input: {
    operationId: string;
    ref: WorkspaceRef;
    claimRef: string;
    ownerRef: string;
    evidence: { runId: string; attemptId: string; terminal: boolean; cleanup: 'confirmed' | 'unknown' };
  }, options: { authorize?: () => void } = {}): AccessClaim | undefined {
    const { evidence } = input;
    if (!evidence.terminal || evidence.cleanup !== 'confirmed') {
      throw new WorkspaceError('RECOVERY_UNPROVEN', 'claim recovery requires terminal attempt and confirmed cleanup');
    }
    return withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const record = this.readRecord(input.ref.workspaceId);
      if (record === undefined) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace not found: ${input.ref.workspaceId}`);
      if (record.ownerRef !== input.ownerRef) throw new WorkspaceError('WORKSPACE_FORBIDDEN', `workspace ${input.ref.workspaceId} belongs to another owner`);
      if (record.generation !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', `workspace generation ${record.generation} != ${input.ref.generation}`);
      const claim = this.listClaims(input.ref.workspaceId).find((entry) => entry.claimRef === input.claimRef && entry.state === 'active');
      if (claim === undefined) return undefined;
      if (claim.subjectRef !== `${evidence.runId}/${evidence.attemptId}`) {
        throw new WorkspaceError('RECOVERY_UNPROVEN', 'claim is not bound to the exact attempt in the recovery evidence');
      }
      const released: AccessClaim = { ...claim, state: 'released', releasedAt: Date.now(), releaseOperationId: input.operationId };
      this.writeClaim(released);
      return released;
    });
  }

  close(input: { operationId: string; ref: WorkspaceRef; disposition: 'retain' | 'remove_clean'; finalReadClaimToken?: string; ownerRef?: string }, options: { authorize?: () => void } = {}): WorkspaceRecord {
    safeId(input.operationId, 'operationId');
    return withRuntimeLockRetry(this.agentDir, () => {
      options.authorize?.();
      const record = this.readRecord(input.ref.workspaceId);
      if (record === undefined) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `workspace not found: ${input.ref.workspaceId}`);
      if (record.generation !== input.ref.generation) throw new WorkspaceError('GENERATION_MISMATCH', 'workspace generation mismatch');
      if (input.ownerRef !== undefined && record.ownerRef !== input.ownerRef) throw new WorkspaceError('WORKSPACE_FORBIDDEN', `workspace ${input.ref.workspaceId} belongs to another owner`);
      if (record.state === 'closed') return record;
      const active = this.listClaims(record.workspaceId).filter((claim) => claim.state === 'active');
      let finalClaim: AccessClaim | undefined;
      if (input.finalReadClaimToken !== undefined) {
        finalClaim = active.find((claim) => claim.access === 'read' && claim.tokenHash === hashToken(input.finalReadClaimToken as string));
        if (finalClaim === undefined) throw new WorkspaceError('CLAIM_TOKEN', 'final read claim token does not match');
      }
      const blocking = active.filter((claim) => claim.claimRef !== finalClaim?.claimRef);
      if (blocking.length > 0) throw new WorkspaceError('WORKSPACE_CLAIMED', 'workspace still has active claims');
      if (finalClaim !== undefined) this.writeClaim({ ...finalClaim, state: 'released', releasedAt: Date.now() });
      if (input.disposition === 'remove_clean') {
        if (existsSync(record.canonicalRoot)) {
          // Include ignored files: gitignored outputs are still undelivered user data.
          const status = git(record.canonicalRoot, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching']).trim();
          if (status.length > 0) throw new WorkspaceError('WORKSPACE_DIRTY', 'workspace has uncommitted, untracked or ignored data');
          const head = git(record.canonicalRoot, ['rev-parse', 'HEAD']).trim();
          if (head !== record.baseOid) throw new WorkspaceError('WORKSPACE_DIRTY', 'workspace has undelivered commits');
          try {
            git(this.repoRoot, ['worktree', 'remove', record.canonicalRoot]);
          } catch {
            throw new WorkspaceError('CLOSE_FAILED', `git worktree remove failed: ${record.canonicalRoot}`);
          }
        } else {
          // Crash prefix recovery: tree may already be physically removed before the record was marked closed.
          const listed = git(this.repoRoot, ['worktree', 'list', '--porcelain']);
          if (listed.split('\n').some((line) => line === `worktree ${record.canonicalRoot}`)) {
            throw new WorkspaceError('CLOSE_FAILED', `workspace path is missing but still registered: ${record.canonicalRoot}`);
          }
        }
      }
      const closed: WorkspaceRecord = { ...record, state: 'closed', updatedAt: Date.now() };
      this.writeRecord(closed);
      return closed;
    });
  }

  /** 统计属于某 owner 的活跃 workspace claim（owner.close 事务前查询，不依赖进程内缓存）。 */
  activeClaimCount(ownerRef: string): number {
    if (!existsSync(this.paths.workspacesRoot)) return 0;
    let count = 0;
    for (const name of readdirSync(this.paths.workspacesRoot)) {
      if (!name.endsWith('.json')) continue;
      const workspaceId = name.slice(0, -'.json'.length);
      let record: WorkspaceRecord | undefined;
      try { record = this.readRecord(workspaceId); } catch { continue; }
      if (record === undefined) continue;
      if (record.ownerRef === ownerRef) {
        for (const claim of this.listClaims(workspaceId)) {
          if (claim.state === 'active' && claim.ownerRef === ownerRef) count += 1;
        }
      }
    }
    return count;
  }

  private recordPath(workspaceId: string): string {
    safeId(workspaceId, 'workspaceId');
    return path.join(this.paths.workspacesRoot, `${workspaceId}.json`);
  }

  private claimDir(workspaceId: string): string {
    safeId(workspaceId, 'workspaceId');
    return path.join(this.paths.claimsRoot, workspaceId);
  }

  private claimOperationPath(workspaceId: string, kind: 'claim' | 'release', key: string): string {
    safeId(workspaceId, 'workspaceId');
    return path.join(this.paths.claimsRoot, 'operations', workspaceId, kind, `${key}.json`);
  }

  private hasPendingReleaseIntent(workspaceId: string): boolean {
    const dir = path.join(this.paths.claimsRoot, 'operations', workspaceId, 'release');
    if (!existsSync(dir)) return false;
    const activeRefs = new Set(this.listClaims(workspaceId).filter((claim) => claim.state === 'active').map((claim) => claim.claimRef));
    if (activeRefs.size === 0) return false;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      const key = name.slice(0, -'.json'.length);
      const operation = this.readClaimOperation(workspaceId, 'release', key);
      if (operation !== undefined && activeRefs.has(operation.claimRef)) return true;
    }
    return false;
  }

  private readClaimOperation(workspaceId: string, kind: 'claim' | 'release', key: string): { operationId: string; requestDigest: string; claimRef: string } | undefined {
    const file = this.claimOperationPath(workspaceId, kind, key);
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (parsed.version !== 1 || parsed.kind !== kind || parsed.workspaceId !== workspaceId
        || typeof parsed.operationId !== 'string' || typeof parsed.requestDigest !== 'string' || typeof parsed.claimRef !== 'string') {
        throw new Error('identity mismatch');
      }
      return { operationId: parsed.operationId, requestDigest: parsed.requestDigest, claimRef: parsed.claimRef };
    } catch {
      throw new WorkspaceError('CORRUPT_WORKSPACE', `claim operation record is corrupt: ${key}`);
    }
  }

  private writeClaimOperation(workspaceId: string, kind: 'claim' | 'release', key: string, operationId: string, requestDigest: string, claimRef: string): void {
    const file = this.claimOperationPath(workspaceId, kind, key);
    ensurePrivateDir(path.dirname(file));
    atomicWriteFile(file, `${JSON.stringify({ version: 1, kind, workspaceId, operationId, requestDigest, claimRef, createdAt: Date.now() }, null, 2)}\n`);
  }

  private readRecord(workspaceId: string): WorkspaceRecord | undefined {
    const file = this.recordPath(workspaceId);
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as WorkspaceRecord;
      if (parsed.version !== 1 || parsed.workspaceId !== workspaceId) throw new Error('identity mismatch');
      return parsed;
    } catch {
      throw new WorkspaceError('CORRUPT_WORKSPACE', `workspace record is corrupt: ${workspaceId}`);
    }
  }

  private writeRecord(record: WorkspaceRecord): void {
    ensurePrivateDir(this.paths.workspacesRoot);
    atomicWriteFile(this.recordPath(record.workspaceId), `${JSON.stringify(record, null, 2)}\n`);
  }

  private listClaims(workspaceId: string): AccessClaim[] {
    const dir = this.claimDir(workspaceId);
    if (!existsSync(dir)) return [];
    const claims: AccessClaim[] = [];
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      try {
        const claim = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as AccessClaim;
        if (claim.version === 1 && claim.workspaceId === workspaceId) claims.push(claim);
      } catch {
        throw new WorkspaceError('CORRUPT_WORKSPACE', `claim record is corrupt: ${name}`);
      }
    }
    return claims;
  }

  private writeClaim(claim: AccessClaim): void {
    ensurePrivateDir(this.claimDir(claim.workspaceId));
    atomicWriteFile(path.join(this.claimDir(claim.workspaceId), `${claim.claimRef}.json`), `${JSON.stringify(claim, null, 2)}\n`);
  }
}
