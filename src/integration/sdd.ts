import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { AgentDefinition } from '../definitions/agents.ts';
import type { AgentRun, SubagentService } from '../runtime/subagent-service.ts';
import { writeOnceFile } from '../storage/atomic.ts';
import { TASK_NAMESPACE, canonicalJson, digestOf, uuidV5 } from '../runtime/identity.ts';
import { parseReviewReport, type ReviewReport } from '../definitions/review-schema.ts';

export interface SddIdentity {
  deliveryId: string;
  base: string;
  createdAt: number;
  owner?: { sessionId: string; branchId?: string };
  git?: { root: string; commonDir: string; worktree: string; baseHead: string | null };
}

export interface SddBinding {
  nodeId: string;
  role: string;
  agentId: string;
  schemaSha256: string;
  round: string;
  boundAt: number;
}

export interface SddDispatch {
  nodeId: string;
  runId: string;
  attemptId: string;
  dispatchedAt: number;
}

export interface SddReuseLink {
  nodeId: string;
  sourceRunId: string;
  sourceAttemptId: string;
  reuseKey: string;
  linkedAt: number;
}

export interface SddNode {
  nodeId: string;
  deliveryId: string;
  role: string;
  schemaSha256: string;
  correlation: string;
  runId: string;
  attemptId: string;
  state: string;
  structuredOutput?: unknown;
  verdict?: ReviewReport['verdict'];
  recordedAt: number;
}

export interface CompletedResult {
  ok: boolean;
  stopped: boolean;
  detached: boolean;
  interrupted: boolean;
  structuredOutput?: unknown;
}

export class SddError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'SddError';
    this.code = code;
  }
}

function atomicWrite(file: string, content: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function mapRunToCompleted(run: AgentRun): CompletedResult {
  return {
    ok: run.state === 'succeeded',
    stopped: run.state === 'cancelled',
    detached: run.availability === 'unknown',
    interrupted: run.state === 'interrupted',
    ...(run.structured === undefined ? {} : { structuredOutput: run.structured }),
  };
}

export interface SddCoordinatorOptions {
  store: SddStore;
  service: Pick<SubagentService, 'admitBatch' | 'get' | 'wait'>;
  schemas: Readonly<Record<string, unknown>>;
  allowedRoles: readonly string[];
  reviewRoles?: readonly string[];
  owner?: { sessionId: string; branchId?: string };
  findAgent(id: string): AgentDefinition | undefined;
}

export interface SddNodeInput {
  role: string;
  agentId: string;
  task: string;
  mode: 'foreground' | 'background';
  cwd: string;
  correlation: string;
  /** 显式节点身份（用户/受信 caller 已 bind）；缺省时按 delivery+correlation 派生稳定 ID。 */
  nodeId?: string;
}

export class SddCoordinator {
  private readonly options: SddCoordinatorOptions;

  constructor(options: SddCoordinatorOptions) {
    this.options = options;
  }

  async execute(input: SddNodeInput): Promise<{ run: AgentRun; node: SddNode }> {
    if (!this.options.allowedRoles.includes(input.role)) throw new SddError(`role is not allowed: ${input.role}`, 'ROLE_NOT_ALLOWED');
    const schema = this.options.schemas[input.role];
    if (schema === undefined) throw new SddError(`no bound schema for role: ${input.role}`, 'SCHEMA_NOT_BOUND');
    const agent = this.options.findAgent(input.agentId);
    if (agent === undefined) throw new SddError(`agent not found: ${input.agentId}`, 'AGENT_NOT_FOUND');
    const schemaSha256 = SddStore.schemaHash(schema);
    const nodeId = input.nodeId ?? `node-${digestOf({ delivery: this.options.store.deliveryId, correlation: input.correlation }).slice(0, 16)}`;
    // 与 task 工具一致的稳定身份：同一节点重放不再派发。
    const requestId = uuidV5(TASK_NAMESPACE, canonicalJson(['pi-subagents/sdd/v1', this.options.store.deliveryId, nodeId]));
    const requestDigest = digestOf({ role: input.role, agentId: input.agentId, task: input.task, mode: input.mode, schemaSha256, correlation: input.correlation });
    const bound = this.options.store.readBindings()[nodeId] !== undefined;
    if (bound) this.options.store.claimNode(nodeId, requestId);
    let admitted;
    try {
      admitted = this.options.service.admitBatch({
      delegationId: requestId,
      requestId,
      requestDigest,
      goal: `SDD ${input.role}: ${input.correlation}`.slice(0, 1024),
      mode: input.mode,
      owner: {
        ...(this.options.owner?.sessionId === undefined ? {} : { sessionId: this.options.owner.sessionId }),
        ...(this.options.owner?.branchId === undefined ? {} : { branchId: this.options.owner.branchId }),
      },
      items: [{
        agent,
        task: input.task,
        mode: input.mode,
        cwd: input.cwd,
        nodeId,
        outputSchema: schema as Record<string, unknown>,
        ...(this.options.owner?.sessionId === undefined ? {} : { sessionId: this.options.owner.sessionId }),
        ...(this.options.owner?.branchId === undefined ? {} : { branchId: this.options.owner.branchId }),
      }],
      });
    } catch (error) {
      if (bound) this.options.store.releaseClaim(nodeId, requestId);
      throw error;
    }
    const member = admitted.admission.members[0];
    const live = member === undefined ? undefined : this.options.service.get(member.runId);
    const run = live ?? (admitted.runs[0] as AgentRun);
    const settled = run.state === 'queued' || run.state === 'starting' || run.state === 'running' || run.state === 'cancelling'
      ? await this.options.service.wait(run.runId)
      : run;
    // 只有用户 bind 过的节点才进入派发索引（受信 coordinator 可没有 bind）。
    if (member !== undefined && this.options.store.readBindings()[nodeId] !== undefined && this.options.store.readDispatches()[nodeId] === undefined) {
      this.options.store.markDispatched({ nodeId, runId: member.runId, attemptId: member.initialAttemptId });
    }
    const isReview = this.options.reviewRoles?.includes(input.role) === true;
    const verdict = isReview && settled.structured !== undefined ? SddStore.validateReviewOutput(settled.structured).verdict : undefined;
    const node = this.options.store.record({
      nodeId,
      role: input.role,
      schemaSha256,
      correlation: input.correlation,
      runId: settled.runId,
      attemptId: settled.attemptId,
      state: settled.state,
      ...(settled.structured === undefined ? {} : { structuredOutput: settled.structured }),
      ...(verdict === undefined ? {} : { verdict }),
    });
    return { run: settled, node };
  }
}

export class SddStore {
  readonly root: string;
  readonly deliveryId: string;
  private readonly identityPath: string;
  private readonly nodesPath: string;

  constructor(root: string, deliveryId: string, options: { create?: boolean } = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(deliveryId)) throw new SddError('invalid delivery id', 'INVALID_DELIVERY');
    this.root = path.join(path.resolve(root), deliveryId);
    this.deliveryId = deliveryId;
    this.identityPath = path.join(this.root, 'identity.json');
    this.nodesPath = path.join(this.root, 'runtime-nodes.jsonl');
    if (options.create !== false) mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (existsSync(this.root) && lstatSync(this.root).isSymbolicLink()) throw new SddError('sdd root must not be a symlink', 'UNSAFE_PATH');
    if (existsSync(this.nodesPath) && lstatSync(this.nodesPath).isSymbolicLink()) throw new SddError('sdd nodes must not be a symlink', 'UNSAFE_PATH');
  }

  /** 只读：不创建 identity（status 必须无副作用）。 */
  readIdentity(): SddIdentity | undefined {
    if (!existsSync(this.identityPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.identityPath, 'utf8')) as SddIdentity;
    } catch (error) {
      throw new SddError(`corrupt identity: ${String(error)}`, 'CORRUPT_IDENTITY');
    }
  }

  identity(base: string): SddIdentity {
    const existing = this.readIdentity();
    if (existing !== undefined) return existing;
    const identity = { deliveryId: this.deliveryId, base, createdAt: Date.now() };
    atomicWrite(this.identityPath, JSON.stringify(identity, null, 2));
    return identity;
  }

  /**
   * 用户显式初始化 delivery（受信安全边界）：同 ID 不同 owner/base/git 一律拒绝。
   * 相同输入重复执行幂等。
   */
  init(input: { base: string; owner: { sessionId: string; branchId?: string }; git: SddIdentity['git'] }): { identity: SddIdentity; created: boolean } {
    const candidate: SddIdentity = {
      deliveryId: this.deliveryId,
      base: input.base,
      createdAt: Date.now(),
      owner: input.owner,
      ...(input.git === undefined ? {} : { git: input.git }),
    };
    const existing = this.readIdentity();
    if (existing === undefined) {
      atomicWrite(this.identityPath, JSON.stringify(candidate, null, 2));
      return { identity: candidate, created: true };
    }
    const sameOwner = existing.owner?.sessionId === candidate.owner?.sessionId && existing.owner?.branchId === candidate.owner?.branchId;
    const sameBase = existing.base === candidate.base;
    const sameGit = JSON.stringify(existing.git ?? null) === JSON.stringify(candidate.git ?? null);
    if (!sameOwner || !sameBase || !sameGit) {
      throw new SddError('delivery already initialized with a different owner/base/worktree', 'DELIVERY_CONFLICT');
    }
    return { identity: existing, created: false };
  }

  get bindingsPath(): string { return path.join(this.root, 'bindings.json'); }
  get dispatchPath(): string { return path.join(this.root, 'dispatched.json'); }
  get reusePath(): string { return path.join(this.root, 'reuse.json'); }

  /** 绑定固定角色/schema/轮次；同一节点不得改绑定。 */
  bind(input: Omit<SddBinding, 'boundAt'>): { binding: SddBinding; created: boolean } {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.nodeId)) throw new SddError('invalid node id', 'INVALID_NODE');
    if (input.schemaSha256.length !== 64) throw new SddError('schema hash must be sha256', 'INVALID_SCHEMA');
    const bindings = this.readBindings();
    const existing = bindings[input.nodeId];
    if (existing !== undefined) {
      const same = existing.role === input.role && existing.agentId === input.agentId && existing.schemaSha256 === input.schemaSha256 && existing.round === input.round;
      if (!same) throw new SddError(`node ${input.nodeId} is already bound differently`, 'NODE_ALREADY_BOUND');
      return { binding: existing, created: false };
    }
    const binding: SddBinding = { ...input, boundAt: Date.now() };
    atomicWrite(this.bindingsPath, JSON.stringify({ ...bindings, [input.nodeId]: binding }, null, 2));
    return { binding, created: true };
  }

  readBindings(): Record<string, SddBinding> {
    if (!existsSync(this.bindingsPath)) return {};
    try {
      return JSON.parse(readFileSync(this.bindingsPath, 'utf8')) as Record<string, SddBinding>;
    } catch (error) {
      throw new SddError(`corrupt bindings: ${String(error)}`, 'CORRUPT_BINDINGS');
    }
  }

  /**
   * 派发前的节点占用（write-once，先于 admission 提交与 pump）。
   * 同一 toolCall 的幂等重试允许；其它调用占同一节点返回 SDD_NODE_ALREADY_DISPATCHED。
   */
  claimNode(nodeId: string, token: string): 'claimed' | 'same-claim' {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(nodeId)) throw new SddError('invalid node id', 'INVALID_NODE');
    if (this.readBindings()[nodeId] === undefined) throw new SddError(`node ${nodeId} is not bound`, 'NODE_NOT_BOUND');
    const dir = path.join(this.root, 'claims');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${nodeId}.json`);
    if (writeOnceFile(file, JSON.stringify({ nodeId, token, claimedAt: Date.now() }, null, 2))) return 'claimed';
    try {
      const existing = JSON.parse(readFileSync(file, 'utf8')) as { token?: unknown };
      if (existing.token === token) return 'same-claim';
    } catch {
      // 损坏占用记录按冲突处理
    }
    throw new SddError(`SDD_NODE_ALREADY_DISPATCHED: ${nodeId}`, 'SDD_NODE_ALREADY_DISPATCHED');
  }

  /** 准入失败时释放本次占用（只删除与 token 匹配的记录）。 */
  releaseClaim(nodeId: string, token: string): boolean {
    const file = path.join(this.root, 'claims', `${nodeId}.json`);
    try {
      const existing = JSON.parse(readFileSync(file, 'utf8')) as { token?: unknown };
      if (existing.token !== token) return false;
      unlinkSync(file);
      return true;
    } catch {
      return false;
    }
  }

  /** 一次性派发登记：同节点已派发（含 unknown）时拒绝再次派发。 */
  markDispatched(input: Omit<SddDispatch, 'dispatchedAt'>): SddDispatch {
    const bindings = this.readBindings();
    if (bindings[input.nodeId] === undefined) throw new SddError(`node ${input.nodeId} is not bound`, 'NODE_NOT_BOUND');
    const dispatches = this.readDispatches();
    const existing = dispatches[input.nodeId];
    if (existing !== undefined) throw new SddError(`SDD_NODE_ALREADY_DISPATCHED: ${input.nodeId}`, 'SDD_NODE_ALREADY_DISPATCHED');
    const record: SddDispatch = { ...input, dispatchedAt: Date.now() };
    atomicWrite(this.dispatchPath, JSON.stringify({ ...dispatches, [input.nodeId]: record }, null, 2));
    return record;
  }

  readDispatches(): Record<string, SddDispatch> {
    if (!existsSync(this.dispatchPath)) return {};
    try {
      return JSON.parse(readFileSync(this.dispatchPath, 'utf8')) as Record<string, SddDispatch>;
    } catch (error) {
      throw new SddError(`corrupt dispatch records: ${String(error)}`, 'CORRUPT_DISPATCH');
    }
  }

  /** 复用登记：只记录对原始成功 attempt 的引用，不重新执行。 */
  linkReuse(input: Omit<SddReuseLink, 'linkedAt'>): SddReuseLink {
    const bindings = this.readBindings();
    if (bindings[input.nodeId] === undefined) throw new SddError(`node ${input.nodeId} is not bound`, 'NODE_NOT_BOUND');
    const links = this.readReuseLinks();
    const existing = links[input.nodeId];
    if (existing !== undefined) {
      if (existing.sourceRunId === input.sourceRunId && existing.sourceAttemptId === input.sourceAttemptId) return existing;
      throw new SddError(`node ${input.nodeId} already references another source attempt`, 'REUSE_CONFLICT');
    }
    const record: SddReuseLink = { ...input, linkedAt: Date.now() };
    atomicWrite(this.reusePath, JSON.stringify({ ...links, [input.nodeId]: record }, null, 2));
    return record;
  }

  readReuseLinks(): Record<string, SddReuseLink> {
    if (!existsSync(this.reusePath)) return {};
    try {
      return JSON.parse(readFileSync(this.reusePath, 'utf8')) as Record<string, SddReuseLink>;
    } catch (error) {
      throw new SddError(`corrupt reuse links: ${String(error)}`, 'CORRUPT_REUSE');
    }
  }

  record(input: Omit<SddNode, 'nodeId' | 'deliveryId' | 'recordedAt'> & { nodeId?: string }): SddNode {
    if (input.schemaSha256.length !== 64) throw new SddError('schema hash must be sha256', 'INVALID_SCHEMA');
    if (input.correlation.trim().length === 0) throw new SddError('correlation is required', 'INVALID_CORRELATION');
    const node: SddNode = { ...input, nodeId: input.nodeId ?? randomUUID(), deliveryId: this.deliveryId, recordedAt: Date.now() };
    const fd = openSync(this.nodesPath, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(node)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return node;
  }

  load(): SddNode[] {
    if (!existsSync(this.nodesPath)) return [];
    return readFileSync(this.nodesPath, 'utf8').split('\n').filter((line) => line.length > 0).map((line, index) => {
      try {
        return JSON.parse(line) as SddNode;
      } catch (error) {
        throw new SddError(`corrupt node line ${index + 1}: ${String(error)}`, 'CORRUPT_NODE');
      }
    });
  }

  latest(correlation: string): SddNode | undefined {
    return this.load().filter((node) => node.correlation === correlation).at(-1);
  }

  static schemaHash(schema: unknown): string {
    return createHash('sha256').update(JSON.stringify(schema)).digest('hex');
  }

  static validateReviewOutput(value: unknown): ReviewReport {
    return parseReviewReport(value);
  }
}
