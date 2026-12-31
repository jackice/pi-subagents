import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { sdkCheckSchema } from './sdk-compat.ts';
import path from 'node:path';
import type { AgentDefinition } from '../definitions/agents.ts';
import { classifyCapacityReserveFailure, type GlobalCapacity, type Reservation } from './capacity.ts';
import { AdmissionStore, type AdmissionOwner, type AdmissionRecord, type CommitResult } from '../storage/admission-store.ts';
import type { ControlState, ControlTarget } from '../storage/control-store.ts';
import { StorageError } from '../storage/atomic.ts';
import { processStart } from './process-tree.ts';
import { RuntimeLockError } from './lock.ts';
import { FAILURE_CODES, capacityErrorDetail, describeFailure, errorCodeOf } from './error-codes.ts';
import { buildRunRecord, copyRun, isTerminalRunState } from './run-policy.ts';
import { canonicalJson, digestOf, TASK_NAMESPACE, uuidV5 } from './identity.ts';
import type { OperationMember, OperationStore } from '../storage/operation-store.ts';
import type { AccessClaim, ManagedWorkspaces, WorkspaceRef } from '../worktree/managed.ts';
import { InputStagingError, stageInputs, verifyStagedInputs, type InputSpec, type StagedInputDigest } from './input-staging.ts';
import { isReviewRole, reviewVerdictOf } from '../definitions/review-schema.ts';
import { mergeModelInfo, normalizeModelInfo, type AttemptModelInfo } from './model-info.ts';
import { mergeObservationBinding } from '../observation/observation-file.ts';
import { WRITE_TOOLS } from './read-scope.ts';
import { decideAdoptedTerminal } from './result-envelope.ts';
import { ControllerLeaseStore } from './lease.ts';

export type RunState =
  | 'queued'
  | 'starting'
  | 'running'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type RunMode = 'foreground' | 'background';

export type RunCleanup = 'pending' | 'confirmed' | 'unknown';

export const MISSING_ADMISSION_EXECUTION = 'admission member has no live or persisted execution record; not re-dispatched';

/** 容量锁竞争诊断：排队任务因运行时锁被占用而等待时的只读视图。 */
export interface CapacityContentionDiagnostic {
  readonly runId: string;
  readonly attemptId: string;
  /** 连续遇到锁竞争的尝试次数 */
  readonly attempts: number;
  /** 首次进入竞争等待的时间戳 */
  readonly since: number;
  /** 最近一次安排的退避延迟（毫秒） */
  readonly nextDelayMs: number;
  readonly code: 'LOCK_HELD';
  /** 可执行的恢复建议 */
  readonly recovery: string;
}

const CAPACITY_POLL_MS = 1000;
const CAPACITY_RETRY_MIN_MS = 50;
const FENCE_WAIT_BUDGET_MS = 2000;
const FENCE_RETRY_MIN_MS = 10;
const FENCE_RETRY_MAX_MS = 100;

function sleepMs(ms: number): Promise<void> {
  // 运行时任务推进的等待（栅栏重试/容量轮询）不能 unref：没有其它句柄时进程会提前退出，任务永不结算。
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface RunUsage {
  completeness: 'complete' | 'partial' | 'unknown';
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  modelRequests?: number;
}

export interface ObservationBinding {
  /** 受信 SDK 生成的 child session 路径。 */
  readonly sessionPath: string;
  readonly nativeSessionId?: string;
  /** prompt 前的 branch leaf；首次为 genesis/root。 */
  readonly startAnchor?: string | null;
  /** 终态前最后确认的 branch leaf。 */
  readonly endAnchor?: string | null;
  /** 运行中 SDK 已确认的当前 leaf。 */
  readonly currentAnchor?: string;
  /** 仅当原生 Session 被证明是新 genesis 时出现（startAnchor:null）。 */
  readonly genesis?: boolean;
  readonly coverage: 'exact' | 'session-only';
}

export interface AgentRun {
  runId: string;
  attemptId: string;
  agentId: string;
  task: string;
  mode: RunMode;
  state: RunState;
  cwd: string;
  tools: readonly string[];
  queuedAt: number;
  startedAt?: number | undefined;
  endedAt?: number | undefined;
  output?: string | undefined;
  structured?: unknown | undefined;
  lastTool?: string | undefined;
  outputSchema?: Record<string, unknown> | undefined;
  /** H1-04：通用 caller schema 模式；不派生工程 verdict。 */
  genericSchema?: boolean | undefined;
  /** H1-04：只读 path guard 允许的额外受信根。 */
  inputPaths?: readonly string[] | undefined;
  /** Admitted staged input digests re-verified before every backend start. */
  inputDigests?: readonly StagedInputDigest[] | undefined;
  error?: string | undefined;
  sessionPath?: string | undefined;
  /** 可选观测绑定：允许运行中按精确 Attempt 读取原生 Session。 */
  observation?: ObservationBinding | undefined;
  parentRunId?: string | undefined;
  sessionId?: string | undefined;
  branchId?: string | undefined;
  availability?: 'unknown' | undefined;
  worktreePath?: string | undefined;
  worktreeLease?: string | undefined;
  worktreeRoot?: string | undefined;
  workspaceRef?: WorkspaceRef | undefined;
  workspaceClaimRef?: string | undefined;
  /** 有效权限（只在准入时计算/继承，续跑不得扩大）。 */
  access?: 'read' | 'write' | undefined;
  /** 准入时 owner 控制世代；workspace claim 绑定真实 generation。 */
  ownerGeneration?: number | undefined;
  /** 有效扩展声明（续跑继承，避免重新解析获得新扩展）。 */
  extensions?: readonly string[] | undefined;
  extensionPaths?: readonly string[] | undefined;
  reusedFrom?: { runId: string | undefined; attemptId: string } | undefined;
  /** SDD 节点身份（仅受信 delivery 绑定使用）。 */
  nodeId?: string | undefined;
  /** 准入时冻结的角色绑定摘要；用于启动前漂移核验。 */
  agentDigest?: string | undefined;
  /** 实际执行模型事实；旧记录缺省为 unknown。 */
  modelInfo?: AttemptModelInfo | undefined;
  /** 本次占用的容量槽与 token（用于 confirmCleanup/离线对账精确释放）。 */
  reservation?: { slot: number; token: string } | undefined;
  /** 业务 verdict（与执行 state 独立）。 */
  verdict?: 'pass' | 'fail' | 'blocked' | undefined;
  /** 复用审计：源 attempt 与任务/schema/agent/node 摘要的稳定指纹。 */
  reuseKey?: string | undefined;
  /** 终态时记录的工作区内容指纹；复用前必须重新核对。 */
  workspaceFingerprint?: string | undefined;
  usage: RunUsage;
  cleanup: RunCleanup;
  revision: number;
}

export interface BackendResult {
  output?: string | undefined;
  structured?: unknown | undefined;
  /** 业务 verdict（与执行 state 独立）；仅在结构化 review report 合法时出现。 */
  verdict?: 'pass' | 'fail' | 'blocked' | undefined;
  lastTool?: string | undefined;
  error?: string | undefined;
  usage?: Partial<RunUsage>;
  sessionPath?: string | undefined;
  modelInfo?: AttemptModelInfo | undefined;
  /** 可选观测绑定：允许运行中按精确 Attempt 读取原生 Session。 */
  observation?: ObservationBinding | undefined;
  /** 后端验证过的资源清理结论；缺省表示无法证明（unknown）。 */
  cleanup?: 'confirmed' | 'unknown' | undefined;
}

const FINGERPRINT_MAX_FILES = 2000;
const FINGERPRINT_MAX_BYTES = 64 * 1024 * 1024;
// Explicit ignored-file scope: dependency and VCS metadata trees are not result evidence.
const FINGERPRINT_IGNORED_PREFIXES = ['node_modules/', '.git/'];

function ignoredForFingerprint(relative: string): boolean {
  return FINGERPRINT_IGNORED_PREFIXES.some((prefix) => relative === prefix.slice(0, -1) || relative.startsWith(prefix));
}

/** Content fingerprint over tracked diff + all untracked (including ignored, except dependency/VCS trees). */
export function workspaceContentFingerprint(root: string): string | undefined {
  try {
    const git = (args: readonly string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const head = git(['rev-parse', 'HEAD']).trim();
    const diff = git(['diff', '--binary', 'HEAD']);
    const untracked = git(['ls-files', '--others', '--full-name']).split('\n').filter((line) => line.length > 0 && !ignoredForFingerprint(line)).sort();
    if (untracked.length > FINGERPRINT_MAX_FILES) return undefined;
    let total = 0;
    const untrackedHashes = untracked.map((file) => {
      const absolute = path.join(root, file);
      const info = lstatSync(absolute);
      if (!info.isFile()) return `${file}:special`;
      total += info.size;
      if (total > FINGERPRINT_MAX_BYTES) throw new Error('fingerprint size limit');
      const bytes = readFileSync(absolute);
      return `${file}:${createHash('sha256').update(bytes).digest('hex')}`;
    });
    return digestOf({ head, diff, untrackedHashes });
  } catch {
    return undefined;
  }
}

function filesystemContentFingerprint(root: string): string | undefined {
  const files: string[] = [];
  let totalBytes = 0;
  const visit = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const relative = prefix.length === 0 ? name : `${prefix}/${name}`;
      if (ignoredForFingerprint(relative)) continue;
      const absolute = path.join(dir, name);
      const info = lstatSync(absolute);
      if (info.isSymbolicLink()) {
        files.push(`${relative}:link:${realpathSync(absolute)}`);
        continue;
      }
      if (info.isDirectory()) {
        visit(absolute, relative);
        continue;
      }
      if (!info.isFile()) continue;
      totalBytes += info.size;
      if (files.length >= FINGERPRINT_MAX_FILES || totalBytes > FINGERPRINT_MAX_BYTES) throw new Error('fingerprint limit');
      files.push(`${relative}:${createHash('sha256').update(readFileSync(absolute)).digest('hex')}`);
    }
  };
  try {
    visit(root, '');
    return digestOf({ files });
  } catch {
    return undefined;
  }
}

export function currentWorkspaceFingerprint(root: string): string | undefined {
  return workspaceContentFingerprint(root) ?? filesystemContentFingerprint(root);
}

function cleanupFromError(error: unknown): 'confirmed' | 'unknown' | undefined {
  if (error === null || typeof error !== 'object' || !('cleanup' in error)) return undefined;
  const value = error.cleanup;
  return value === 'confirmed' || value === 'unknown' ? value : undefined;
}

export type AttemptControlCommand = { commandId: string } & ({ kind: 'cancel' } | { kind: 'steer'; message: string });
export type AttemptControlOutcome = { state: ControlState; reason?: string };
interface ControlObservation {
  commandId: string;
  onReceipt: (receipt: AttemptControlOutcome) => void;
}

export interface BackendHandle {
  steer(text: string): Promise<void>;
  abort(): Promise<void>;
  /** detached 只有通过精确 ACK 才返回 delivered；旧包装不能充当该证据。 */
  control?(command: AttemptControlCommand): Promise<AttemptControlOutcome>;
  result: Promise<BackendResult>;
  snapshot?: { state?: string; events?: number; lastTool?: string };
  subscribe?: (listener: (event: unknown) => void) => void;
  close?: () => void;
}

export interface BackendInput {
  runId: string;
  attemptId: string;
  agent: AgentDefinition;
  task: string;
  mode: RunMode;
  cwd: string;
  sessionPath?: string | undefined;
  /** 可选观测绑定：允许运行中按精确 Attempt 读取原生 Session。 */
  observation?: ObservationBinding | undefined;
  outputSchema?: Record<string, unknown> | undefined;
  /** 通用 caller schema：不自动绑定 review schema、不解析 verdict。 */
  genericSchema?: boolean | undefined;
  /** 受信输入暂存根（只读 path guard 允许的额外根）。 */
  inputPaths?: readonly string[] | undefined;
  /** H3 managed workspace：文件工具只允许写入这些 canonical roots。 */
  allowedRoots?: readonly string[] | undefined;
  /** 父进程已占用的容量 token；runner 必须用同一 token claim 才能执行。 */
  reservation?: { token: string } | undefined;
  onTool?: (toolName: string, phase: 'start' | 'end', isError?: boolean) => void;
  /** SDK 在 prompt 前建立 native Session 后回调；失败不得影响执行。 */
  onObservation?: (binding: ObservationBinding) => void;
  /** 真实 assistant usage 边界上的增量观测；终态仍以 BackendResult.usage 为准。 */
  onUsage?: (usage: { input?: number; output?: number; modelRequests?: number }) => void;
  /** 真实 resolved/observed 模型增量；失败不得影响执行。 */
  onModelInfo?: (info: AttemptModelInfo) => void;
}

export interface RunBackend {
  start(input: BackendInput): Promise<BackendHandle>;
}

export interface RunInput {
  agent: AgentDefinition;
  task: string;
  mode: RunMode;
  cwd: string;
  runId?: string | undefined;
  attemptId?: string | undefined;
  sessionId?: string | undefined;
  branchId?: string | undefined;
  worktreePath?: string | undefined;
  worktreeLease?: string | undefined;
  worktreeRoot?: string | undefined;
  workspaceRef?: WorkspaceRef | undefined;
  access?: 'read' | 'write' | undefined;
  ownerGeneration?: number | undefined;
  extensions?: readonly string[] | undefined;
  extensionPaths?: readonly string[] | undefined;
  sessionPath?: string | undefined;
  /** 可选观测绑定：允许运行中按精确 Attempt 读取原生 Session。 */
  observation?: ObservationBinding | undefined;
  parentRunId?: string | undefined;
  reusedFrom?: { runId: string | undefined; attemptId: string } | undefined;
  outputSchema?: Record<string, unknown> | undefined;
  genericSchema?: boolean | undefined;
  inputPaths?: readonly string[] | undefined;
  inputDigests?: readonly StagedInputDigest[] | undefined;
  agentDigest?: string | undefined;
  revalidateAgent?: (() => string) | undefined;
  /** 受信 resolver 提供的输入声明；只在 admission 前暂存，不进入 run 记录。 */
  inputs?: readonly InputSpec[] | undefined;
  nodeId?: string | undefined;
  /** 调用方解析后的实际执行模型/思考等级；缺省时回退到定义字段。 */
  resolvedModel?: { provider: string; id: string } | undefined;
  resolvedThinking?: string | undefined;
}

const MUTATING_TOOLS = WRITE_TOOLS;

/** 变更型判定：写/执行工具，或带未证明只读的扩展（不能只按 agent 名称）。 */
export function isMutatingAgent(agent: AgentDefinition): boolean {
  return agent.tools.some((tool) => (MUTATING_TOOLS as readonly string[]).includes(tool)) || (agent.extensionPaths?.length ?? 0) > 0;
}

/**
 * 统一工作区准入（H2-02）：
 * - 只读任务可共享父 cwd
 * - 后台或多成员中的变更任务必须有独立 worktree（已签收 U02）
 * - 单条前台变更任务允许在父 cwd（父阻塞）
 * - worktree 路径必须绝对、存在、是目录、非 symlink，且成员之间不重复
 */
export function assertWorkspacePolicy(items: ReadonlyArray<{ agent: AgentDefinition; mode: RunMode; worktreePath?: string | undefined; workspaceRef?: WorkspaceRef | undefined }>): void {
  const mutating = items.filter((item) => isMutatingAgent(item.agent));
  if (mutating.length === 0) return;
  // 已验证的 managed workspaceRef 与 worktree 同为独立工作区证据；互斥由 claim 保证。
  for (const item of mutating) {
    if (item.worktreePath === undefined && item.workspaceRef === undefined) {
      if (item.mode === 'background') {
        throw new SubagentRuntimeError('WORKTREE_REQUIRED: background mutating tasks require an independent worktree', 'WORKTREE_REQUIRED');
      }
      if (items.length > 1) {
        throw new SubagentRuntimeError('WORKTREE_REQUIRED: mutating tasks cannot run in a batch on the parent cwd', 'WORKTREE_REQUIRED');
      }
    }
  }
  const paths = mutating.map((item) => item.worktreePath).filter((value): value is string => value !== undefined);
  if (new Set(paths).size !== paths.length) {
    throw new SubagentRuntimeError('WORKTREE_REQUIRED: mutating members must not share one worktree', 'WORKTREE_REQUIRED');
  }
  for (const worktreePath of paths) assertWorktreePath(worktreePath);
}

function assertWorktreePath(worktreePath: string): void {
  if (!path.isAbsolute(worktreePath)) {
    throw new SubagentRuntimeError(`UNSAFE_WORKTREE: worktree path must be absolute: ${worktreePath}`, 'UNSAFE_WORKTREE');
  }
  try {
    if (lstatSync(worktreePath).isSymbolicLink()) {
      throw new SubagentRuntimeError(`UNSAFE_WORKTREE: worktree path must not be a symlink: ${worktreePath}`, 'UNSAFE_WORKTREE');
    }
    if (!lstatSync(worktreePath).isDirectory()) {
      throw new SubagentRuntimeError(`UNSAFE_WORKTREE: worktree path is not a directory: ${worktreePath}`, 'UNSAFE_WORKTREE');
    }
    realpathSync(worktreePath);
  } catch (error) {
    if (error instanceof SubagentRuntimeError) throw error;
    throw new SubagentRuntimeError(`WORKTREE_REQUIRED: worktree path is not usable: ${worktreePath}`, 'WORKTREE_REQUIRED');
  }
  if (!existsSync(worktreePath)) {
    throw new SubagentRuntimeError(`WORKTREE_REQUIRED: worktree path is missing: ${worktreePath}`, 'WORKTREE_REQUIRED');
  }
}

export interface ReuseEvidence {
  attemptId?: string;
  owner?: { sessionId?: string; branchId?: string };
  expectedTaskDigest?: string;
  expectedSchemaDigest?: string;
  expectedAgentDigest?: string;
  node?: { deliveryId: string; nodeId: string };
}

function normalizeTask(task: string): string {
  return task.replace(/\r\n/g, '\n').trim();
}

export interface AdmissionRequest {
  delegationId: string;
  goal: string;
  mode: RunMode;
  requestId: string;
  requestDigest: string;
  /** v2 持久 operation 身份；缺省时保持旧 admission 行为。 */
  operationId?: string;
  /** 未提供时按 operationId 是否存在决定：v2 operation 一律通用 schema。 */
  genericSchema?: boolean;
  inputPaths?: readonly string[];
  /** H1-04：受信输入声明；generic 派发前暂存到 attempt 私有目录。 */
  inputs?: readonly InputSpec[];
  /** 受信 resolver 的允许根；stage 允许 run.cwd 之外的可信附件根。 */
  inputRoots?: readonly string[];
  /** 可信 owner 引用（真实 sessionId 或 opaque ownerRef）；缺省取 owner.sessionId。 */
  ownerRef?: string;
  /** Active controller token validated inside the admission commit lock. */
  controllerToken?: string;
  /** Expected controller generation validated inside the admission commit lock. */
  ownerGeneration?: number;
  /** Explicit trusted ownerless admission route used only when the owner is absent in the commit lock. */
  ownerless?: boolean;
  /** Explicit trusted local Task read-only route; active owner still blocks mutating admission. */
  localReadOnly?: boolean;
  owner?: AdmissionOwner;
  admissionId?: string;
  items: ReadonlyArray<RunInput & { name?: string }>;
}

export interface SubagentServiceOptions {
  backend: RunBackend;
  maxConcurrent?: number;
  maxQueued?: number;
  maxBatch?: number;
  cancelTimeoutMs?: number;
  capacity?: GlobalCapacity;
  admissions?: AdmissionStore;
  /** 新准入持久提交后、成员发布前同步通知；重放不通知。 */
  onAdmission?: (record: AdmissionRecord) => void;
  /** 持久 operation receipt；提供后启用 v2 幂等与重启重放。 */
  operations?: OperationStore;
  /** H1-04：输入暂存所需的 agentDir。 */
  agentDir?: string;
  workspaces?: ManagedWorkspaces;
  /** 跨进程排队计数（来自持久化记录）；缺省只统计本进程队列。 */
  queuedCount?: () => number;
  /** Verify the admitted owner generation is still the active controller before starting. */
  verifyOwnerGeneration?: ((ownerRef: string, expectedGeneration: number) => string | undefined) | undefined;
  /** 启动前的强制持久化（失败则不得启动执行）。 */
  onBeforeStart?: (run: AgentRun) => void;
  onObservation?: (run: AgentRun) => void;
  onUpdate?: (run: AgentRun) => void;
  /** Persist a snapshot; return the authoritative post-transaction snapshot when durable authority rejects or reduces it. */
  onPersist?: (run: AgentRun) => AgentRun | void;
  onSettled?: (run: AgentRun) => void;
}

interface Job {
  run: AgentRun;
  agent?: AgentDefinition;
  revalidateAgent?: (() => string) | undefined;
  handle?: BackendHandle;
  settled: Promise<AgentRun>;
  resolve: (run: AgentRun) => void;
  reject: (error: unknown) => void;
  slotReleased?: boolean;
  activeReleased?: boolean;
  reservation?: Reservation;
  workspaceClaim?: { claim: AccessClaim; token: string };
  cancelTimer?: NodeJS.Timeout;
  startingCancel?: AttemptControlCommand;
  cancelDispatch?: Promise<AttemptControlOutcome>;
  pendingTerminal?: AgentRun | undefined;
  terminalRetryTimer?: NodeJS.Timeout | undefined;
  terminalRetryAttempts?: number | undefined;
  terminalPendingError?: SubagentRuntimeError | undefined;
  slotReleaseDeferred?: boolean | undefined;
}

const MAX_TERMINAL_PERSIST_ATTEMPTS = 7;
const MAX_TERMINAL_SLOW_RETRY_MS = 1000;

export class SubagentRuntimeError extends Error {
  code: string;
  /** 底层存储错误码（如 DURABILITY_UNCERTAIN / ADMISSION_CONFLICT），便于上层诊断 */
  causeCode: string | undefined;
  constructor(message: string, code: string, causeCode?: string) {
    super(message);
    this.name = 'SubagentRuntimeError';
    this.code = code;
    this.causeCode = causeCode;
  }
}

function sameOperationRefs(receipt: readonly OperationMember[], admission: readonly AdmissionRecord['members'][number][]): boolean {
  return receipt.length === admission.length && receipt.every((member, index) => {
    const expected = admission[index];
    return expected !== undefined && member.index === expected.index && member.runId === expected.runId && member.attemptId === expected.initialAttemptId;
  });
}

export class SubagentService {
  private readonly backend: RunBackend;
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private readonly maxBatch: number;
  private readonly cancelTimeoutMs: number;
  private readonly capacity: GlobalCapacity | undefined;
  private readonly admissions: AdmissionStore | undefined;
  private readonly onAdmission: ((record: AdmissionRecord) => void) | undefined;
  private readonly onObservation: ((run: AgentRun) => void) | undefined;
  private readonly operations: OperationStore | undefined;
  private readonly agentDir: string | undefined;
  private readonly workspaces: ManagedWorkspaces | undefined;
  private readonly queuedCount: (() => number) | undefined;
  private readonly verifyOwnerGeneration: ((ownerRef: string, expectedGeneration: number) => string | undefined) | undefined;
  private readonly onBeforeStart: ((run: AgentRun) => void) | undefined;
  private capacityTimer: ReturnType<typeof setTimeout> | undefined;
  private capacityRetryDelayMs = CAPACITY_RETRY_MIN_MS;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly pendingReleases = new Map<string, Job>();
  private readonly capacityContention = new Map<string, CapacityContentionDiagnostic>();
  private readonly resourceIssues = new Map<string, Map<string, string>>();
  private readonly onUpdate: ((run: AgentRun) => void) | undefined;
  private readonly onPersist: ((run: AgentRun) => AgentRun | void) | undefined;
  private readonly onSettled: ((run: AgentRun) => void) | undefined;
  private readonly attemptListeners = new Set<{ refs: ReadonlySet<string>; listener: (run: AgentRun) => void }>();
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private active = 0;

  constructor(options: SubagentServiceOptions) {
    this.backend = options.backend;
    this.maxConcurrent = options.maxConcurrent ?? 2;
    this.maxQueued = options.maxQueued ?? 8;
    this.maxBatch = options.maxBatch ?? 4;
    this.cancelTimeoutMs = options.cancelTimeoutMs ?? 30_000;
    this.capacity = options.capacity;
    this.admissions = options.admissions;
    this.onAdmission = options.onAdmission;
    this.onObservation = options.onObservation;
    this.operations = options.operations;
    this.agentDir = options.agentDir;
    this.workspaces = options.workspaces;
    this.queuedCount = options.queuedCount;
    this.verifyOwnerGeneration = options.verifyOwnerGeneration;
    this.onBeforeStart = options.onBeforeStart;
    this.onUpdate = options.onUpdate;
    this.onPersist = options.onPersist;
    this.onSettled = options.onSettled;
  }

  create(input: RunInput, onCreate?: (run: AgentRun) => void): AgentRun {
    assertWorkspacePolicy([{ agent: input.agent, mode: input.mode, ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }), ...(input.workspaceRef === undefined ? {} : { workspaceRef: input.workspaceRef }) }]);
    if (this.queuedTotal() + 1 > this.maxQueued) throw new SubagentRuntimeError('subagent queue is full', 'QUEUE_FULL');
    const run = this.buildRun(input);
    const { promise, resolve, reject } = Promise.withResolvers<AgentRun>();
    const job: Job = { run, agent: input.agent, settled: promise, resolve, reject, ...(input.revalidateAgent === undefined ? {} : { revalidateAgent: input.revalidateAgent }) };
    this.jobs.set(run.runId, job);
    try {
      onCreate?.(copyRun(run));
    } catch (error) {
      // 注册回调失败必须结算该 job，不能留下无法推进的悬挂记录（与 admitBatch 一致）。
      this.terminal(job, 'failed', `registration failed: ${error instanceof Error ? error.message : String(error)}`);
      return copyRun(job.run);
    }
    this.queue.push(job);
    this.emit(job);
    this.pump();
    return copyRun(run);
  }

  /**
   * 批量准入：先一次性提交不可变 admission 记录，提交成功后才创建 job 并入队。
   * - 提交失败：抛 PERSISTENCE_FAILED，不创建任何 job，不启动模型/工具
   * - 相同 requestId + 相同摘要：返回已提交 admission（不新建 job）
   * - 批内单项注册失败：该项记失败，其余照常（保留槽位语义）
   */
  admitBatch(request: AdmissionRequest, onCreate?: (run: AgentRun) => void): { admission: AdmissionRecord; runs: AgentRun[]; created: boolean } {
    if (request.items.length === 0 || request.items.length > this.maxBatch) {
      throw new SubagentRuntimeError(`batch size must be 1..${this.maxBatch}`, 'INVALID_BATCH');
    }
    const operationId = request.operationId;
    const ownerRef = request.ownerRef ?? request.owner?.sessionId ?? request.requestId;
    const operations = this.operations;
    const operationEnabled = operations !== undefined && operationId !== undefined && this.admissions !== undefined;
    if (operations !== undefined && operationId !== undefined) {
      let lookup: ReturnType<OperationStore['get']>;
      try {
        lookup = operations.get(ownerRef, operationId);
      } catch (error) {
        throw this.operationFailure(error);
      }
      if (lookup?.state === 'committed') {
        if (lookup.receipt.requestDigest !== request.requestDigest) {
          throw new SubagentRuntimeError('PERSISTENCE_FAILED: operation digest mismatch', 'PERSISTENCE_FAILED', 'OPERATION_CONFLICT');
        }
        const admission = this.admissions?.read(lookup.receipt.admissionId);
        if (admission === undefined) {
          throw new SubagentRuntimeError(`PERSISTENCE_FAILED: operation ${operationId} has no admission`, 'PERSISTENCE_FAILED', 'OPERATION_UNKNOWN');
        }
        if (!sameOperationRefs(lookup.receipt.members, admission.members)) {
          throw new SubagentRuntimeError(`PERSISTENCE_FAILED: operation ${operationId} receipt does not match admission`, 'PERSISTENCE_FAILED', 'CORRUPT_OPERATION');
        }
        return { admission, runs: this.replayAdmission(admission), created: false };
      }
      if (lookup?.state === 'prepared' && lookup.prepared.requestDigest !== request.requestDigest) {
        throw new SubagentRuntimeError('PERSISTENCE_FAILED: operation prepared with a different request', 'PERSISTENCE_FAILED', 'OPERATION_CONFLICT');
      }
    }
    if (this.admissions !== undefined) {
      const requestOwnerSession = request.owner?.sessionId;
    const existing = this.admissions.findByRequest(request.requestId).find((record) => (
      requestOwnerSession === undefined || record.owner.sessionId === undefined || record.owner.sessionId === requestOwnerSession
    ));
      if (existing !== undefined) {
        if (existing.requestDigest !== request.requestDigest) {
          throw new SubagentRuntimeError('ADMISSION_CONFLICT: same requestId with a different request digest', 'PERSISTENCE_FAILED', 'ADMISSION_CONFLICT');
        }
        const requestOwner = request.owner?.sessionId;
        const admissionOwner = existing.owner.sessionId;
        if (admissionOwner !== undefined && requestOwner !== admissionOwner) {
          throw new SubagentRuntimeError('FORBIDDEN: admission belongs to another session', 'FORBIDDEN');
        }
        if (operationEnabled && operations !== undefined && operationId !== undefined) {
          this.commitOperation(operations, ownerRef, operationId, request.requestDigest, existing);
        }
        return { admission: existing, runs: this.replayAdmission(existing), created: false };
      }
    }
    assertWorkspacePolicy(request.items.map((item) => ({ agent: item.agent, mode: item.mode, ...(item.worktreePath === undefined ? {} : { worktreePath: item.worktreePath }), ...(item.workspaceRef === undefined ? {} : { workspaceRef: item.workspaceRef }) })));
    if (this.queuedTotal() + request.items.length > this.maxQueued) throw new SubagentRuntimeError('subagent queue is full', 'QUEUE_FULL');
    const refs = operationEnabled && operationId !== undefined
      ? this.deriveOperationRefs(ownerRef, operationId, request.items.length)
      : undefined;
    const genericSchema = request.genericSchema ?? (request.operationId !== undefined && request.items.every((item) => !isMutatingAgent(item.agent)));
    const runs = request.items.map((item, index) => {
      const ref = refs?.[index];
      return this.buildRun({
        ...item,
        ...(item.sessionId === undefined && request.owner?.sessionId !== undefined ? { sessionId: request.owner.sessionId } : {}),
        ...(item.branchId === undefined && request.owner?.branchId !== undefined ? { branchId: request.owner.branchId } : {}),
        ...(genericSchema ? { genericSchema: true } : {}),
        ...(request.inputPaths === undefined ? {} : { inputPaths: request.inputPaths }),
        // 续跑保留源 runId，只由本次 operation 派生新的 attemptId。
        ...(ref === undefined ? {} : { runId: item.runId ?? ref.runId, attemptId: item.attemptId ?? ref.attemptId }),
      });
    });
    for (const [index, run] of runs.entries()) {
      const inputs = request.items[index]?.inputs ?? request.inputs ?? [];
      if (inputs.length === 0) continue;
      if (this.agentDir === undefined) throw new SubagentRuntimeError('PERSISTENCE_FAILED: input staging requires agentDir', 'PERSISTENCE_FAILED', 'INPUT_STAGING_UNAVAILABLE');
      try {
        const staged = stageInputs({ agentDir: this.agentDir, runId: run.runId, attemptId: run.attemptId, allowedRoot: request.inputRoots !== undefined && request.inputRoots.length > 0 ? request.inputRoots : run.cwd, inputs });
        if (staged.length > 0) {
          run.inputPaths = staged.map((item) => item.staged);
          run.inputDigests = staged.map((item) => ({ path: item.staged, sha256: item.sha256, files: item.files, kind: item.kind }));
        }
      } catch (error) {
        if (error instanceof InputStagingError) throw new SubagentRuntimeError(`PERSISTENCE_FAILED: ${error.message}`, 'PERSISTENCE_FAILED', error.code);
        throw error;
      }
    }
    const resolvedDigest = digestOf({
      version: 1,
      members: runs.map((run, index) => {
        const agent = request.items[index]?.agent as AgentDefinition;
        const item = request.items[index];
        return {
          agentId: run.agentId,
          tools: [...run.tools].sort(),
          model: item?.resolvedModel ?? agent.model ?? null,
          thinking: item?.resolvedThinking ?? agent.thinking ?? null,
          instructions: digestOf(agent.instructions ?? ''),
          skills: {
            names: [...agent.skills],
            optional: [...agent.optionalSkills],
            skillInstructions: digestOf(agent.skillInstructions ?? ''),
            optionalSkillInstructions: digestOf(agent.optionalSkillInstructions ?? ''),
            contextInstructions: digestOf(agent.contextInstructions ?? ''),
            inheritedSkills: digestOf(agent.inheritedSkills ?? ''),
          },
          allowedModels: agent.allowedModels === undefined ? null : [...agent.allowedModels].sort(),
          systemPromptMode: agent.systemPromptMode ?? null,
          context: agent.context,
          extensions: [...(agent.extensions ?? [])],
          extensionPaths: [...(agent.extensionPaths ?? [])],
          outputSchema: run.outputSchema ?? null,
          mode: run.mode,
          cwd: run.cwd,
          worktreePath: run.worktreePath ?? null,
        };
      }),
    });
    const record: AdmissionRecord = {
      version: 1,
      admissionId: request.admissionId ?? request.delegationId,
      requestId: request.requestId,
      requestDigest: request.requestDigest,
      resolvedDigest,
      delegationId: request.delegationId,
      goal: request.goal,
      mode: request.mode,
      owner: request.owner ?? {},
      members: runs.map((run, index) => ({
        index,
        agentId: run.agentId,
        runId: run.runId,
        initialAttemptId: run.attemptId,
        task: run.task,
        cwd: run.cwd,
        tools: [...run.tools],
        ...(run.inputPaths === undefined ? {} : { inputPaths: [...run.inputPaths] }),
        ...(run.inputDigests === undefined ? {} : { inputDigests: run.inputDigests.map((item) => ({ ...item })) }),
        ...(run.workspaceRef === undefined ? {} : { workspaceRef: run.workspaceRef }),
        ...(run.access === undefined ? {} : { access: run.access }),
        ...(request.items[index]?.name === undefined ? {} : { name: request.items[index]?.name as string }),
        ...(request.items[index]?.nodeId === undefined ? {} : { nodeId: request.items[index]?.nodeId as string }),
        ...(request.items[index]?.agentDigest === undefined ? {} : { agentDigest: request.items[index]?.agentDigest as string }),
      })),
      createdAt: Date.now(),
    };
    if (operationEnabled && operations !== undefined && operationId !== undefined) {
      try {
        operations.prepare({
          ownerRef,
          operationId,
          requestDigest: request.requestDigest,
          planned: record.members.map((member) => ({ index: member.index, runId: member.runId, attemptId: member.initialAttemptId })),
        });
      } catch (error) {
        throw this.operationFailure(error);
      }
    }
    let committedAdmission: CommitResult | undefined;
    if (this.admissions !== undefined) {
      try {
        const residentIds = new Set([...this.jobs.values()].map((job) => `${job.run.runId}/${job.run.attemptId}`));
        committedAdmission = this.admissions.commitWithQuota(record, {
          limit: this.maxQueued,
          used: () => this.queuedTotal(),
          residentIds: () => residentIds,
          ...(request.controllerToken === undefined ? {} : { ownerToken: request.controllerToken }),
          ...(request.ownerGeneration === undefined ? {} : { ownerGeneration: request.ownerGeneration }),
          ownerless: request.ownerless === true || (request.controllerToken === undefined && request.localReadOnly !== true),
          localReadOnly: request.localReadOnly === true,
        });
      } catch (error) {
        if (error instanceof StorageError && error.code === 'QUEUE_FULL') throw new SubagentRuntimeError('subagent queue is full', 'QUEUE_FULL');
        const causeCode = error instanceof StorageError || error instanceof SubagentRuntimeError ? (error as { code?: string }).code : undefined;
        throw new SubagentRuntimeError(`PERSISTENCE_FAILED: ${error instanceof Error ? error.message : String(error)}`, 'PERSISTENCE_FAILED', causeCode);
      }
    }
    if (operationEnabled && operations !== undefined && operationId !== undefined) {
      this.commitOperation(operations, ownerRef, operationId, request.requestDigest, record);
    }
    if (committedAdmission !== undefined) {
      if (!committedAdmission.created) {
        return { admission: committedAdmission.record, runs: this.replayAdmission(committedAdmission.record), created: false };
      }
      try { this.onAdmission?.(committedAdmission.record); } catch { /* UI 通知不得改变已提交的准入 */ }
    }
    const accepted: AgentRun[] = [];
    request.items.forEach((item, index) => {
      const run = runs[index] as AgentRun;
      const { promise, resolve, reject } = Promise.withResolvers<AgentRun>();
      const job: Job = { run, agent: item.agent, settled: promise, resolve, reject, ...(item.revalidateAgent === undefined ? {} : { revalidateAgent: item.revalidateAgent }) };
      this.jobs.set(run.runId, job);
      try {
        onCreate?.(copyRun(run));
      } catch (error) {
        this.terminal(job, 'failed', `registration failed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      this.queue.push(job);
      this.emit(job);
      accepted.push(copyRun(run));
    });
    this.pump();
    return { admission: record, runs: accepted, created: true };
  }

  private replayAdmission(admission: AdmissionRecord): AgentRun[] {
    return admission.members.map((member) => {
      const live = this.jobs.get(member.runId)?.run;
      return live === undefined ? this.rebuildMissingMember(admission, member) : copyRun(live);
    });
  }

  private deriveOperationRefs(ownerRef: string, operationId: string, count: number): Array<{ runId: string; attemptId: string }> {
    return Array.from({ length: count }, (_, index) => ({
      runId: uuidV5(TASK_NAMESPACE, canonicalJson(['operation-run/v2', ownerRef, operationId, index])),
      attemptId: uuidV5(TASK_NAMESPACE, canonicalJson(['operation-attempt/v2', ownerRef, operationId, index, 0])),
    }));
  }

  private commitOperation(operations: OperationStore, ownerRef: string, operationId: string, requestDigest: string, admission: AdmissionRecord): void {
    const members: OperationMember[] = admission.members.map((member) => ({ index: member.index, runId: member.runId, attemptId: member.initialAttemptId }));
    try {
      const existing = operations.get(ownerRef, operationId);
      if (existing === undefined) {
        // 旧 admission（v1）没有 prepared intent：以 admission 原始 refs 补齐一次。
        operations.prepare({ ownerRef, operationId, requestDigest, planned: members });
      }
      operations.commit({ ownerRef, operationId, requestDigest, admissionId: admission.admissionId, members });
    } catch (error) {
      throw this.operationFailure(error);
    }
  }

  private operationFailure(error: unknown): SubagentRuntimeError {
    if (error instanceof SubagentRuntimeError) return error;
    const code = (error as { code?: string } | undefined)?.code ?? 'OPERATION_ERROR';
    return new SubagentRuntimeError(`PERSISTENCE_FAILED: ${error instanceof Error ? error.message : String(error)}`, 'PERSISTENCE_FAILED', code);
  }

  /** 从 admission 快照重建缺失成员（不创建 job、不启动执行）。 */
  private rebuildMissingMember(admission: AdmissionRecord, member: AdmissionRecord['members'][number]): AgentRun {
    const run: AgentRun = {
      runId: member.runId,
      attemptId: member.initialAttemptId,
      agentId: member.agentId,
      task: member.task,
      mode: admission.mode,
      state: 'interrupted',
      cwd: member.cwd,
      tools: [...member.tools],
      ...(member.inputPaths === undefined ? {} : { inputPaths: [...member.inputPaths] }),
      ...(member.inputDigests === undefined ? {} : { inputDigests: member.inputDigests.map((item) => ({ ...item })) }),
      ...(member.workspaceRef === undefined ? {} : { workspaceRef: member.workspaceRef }),
      ...(member.access === undefined ? {} : { access: member.access }),
      queuedAt: admission.createdAt,
      endedAt: admission.createdAt,
      availability: 'unknown',
      error: MISSING_ADMISSION_EXECUTION,
      usage: { completeness: 'unknown' },
      cleanup: 'unknown',
      revision: 1,
      ...(member.nodeId === undefined ? {} : { nodeId: member.nodeId }),
      ...(member.agentDigest === undefined ? {} : { agentDigest: member.agentDigest }),
      ...(admission.owner.sessionId === undefined ? {} : { sessionId: admission.owner.sessionId }),
      ...(admission.owner.branchId === undefined ? {} : { branchId: admission.owner.branchId }),
    };
    try {
      this.onPersist?.(copyRun(run));
    } catch {
      // 重建记录持久化失败不改变"不可重派"结论
    }
    return run;
  }

  /** 排队数 = 已持久化的 queued 记录（跨进程） ∪ 本进程队列，按 runId 去重。 */
  private queuedTotal(): number {
    const durability = this.queuedCount?.() ?? 0;
    const local = this.queue.filter((job) => job.run.state === 'queued').length;
    return Math.max(durability, local);
  }

  private buildRun(input: RunInput): AgentRun {
    return buildRunRecord(input);
  }

  registerUnknown(run: AgentRun, reason: string): void {
    if (this.jobs.has(run.runId)) return;
    const copy = { ...run, availability: 'unknown' as const, error: reason, revision: run.revision + 1 };
    const { promise, resolve, reject } = Promise.withResolvers<AgentRun>();
    const job: Job = { run: copy, settled: promise, resolve, reject };
    this.jobs.set(copy.runId, job);
    try { this.onPersist?.(copyRun(copy)); } catch { /* keep in-memory unknown visible */ }
    this.emit(job);
  }

  reattach(run: AgentRun, handle: BackendHandle): boolean {
    if (this.jobs.has(run.runId)) return false;
    const existing = this.capacity?.get({ runId: run.runId, attemptId: run.attemptId });
    const reservation = existing === undefined
      ? this.capacity?.reserve({ runId: run.runId, attemptId: run.attemptId })
      : undefined;
    if (this.capacity !== undefined && existing === undefined && reservation === undefined) return false;
    const token = existing?.token ?? reservation?.token ?? '';
    try {
      if (existing !== undefined) {
        // 既有 reservation 可能是 reserved（父进程遗留）：用其原身份 claim，失败即拒绝 attach。
        if (existing.state !== 'claimed') {
          const claimed = this.capacity?.claim(
            { runId: run.runId, attemptId: run.attemptId },
            token,
            { pid: existing.pid, start: existing.start },
          );
          if (claimed === false) return false;
        }
      } else {
        this.capacity?.claim({ runId: run.runId, attemptId: run.attemptId }, token, { pid: process.pid, start: processStart(process.pid) });
      }
    } catch {
      return false;
    }
    const copy = copyRun(run);
    if (existing !== undefined) copy.reservation = { slot: existing.slot, token: existing.token };
    copy.state = run.state === 'cancelling' ? 'cancelling' : 'running';
    copy.cleanup = 'pending';
    copy.error = undefined;
    copy.endedAt = undefined;
    copy.output = undefined;
    copy.structured = undefined;
    copy.usage = { completeness: 'unknown' };
    copy.revision += 1;
    const { promise, resolve, reject } = Promise.withResolvers<AgentRun>();
    if (handle.snapshot?.lastTool !== undefined) copy.lastTool = handle.snapshot.lastTool;
    if (handle.snapshot?.state === 'running' || handle.snapshot?.state === 'starting' || handle.snapshot?.state === 'cancelling') {
      if (copy.state !== 'cancelling') copy.state = handle.snapshot.state;
    }
    const attached: Reservation | undefined = existing === undefined ? reservation : { ...existing };
    const job: Job = { run: copy, handle, settled: promise, resolve, reject, ...(attached === undefined ? {} : { reservation: attached }) };
    this.jobs.set(copy.runId, job);
    this.active += 1;
    handle.subscribe?.((event) => this.applyRemoteEvent(job, event));
    this.emit(job);
    this.watch(job, handle);
    return true;
  }

  private applyRemoteEvent(job: Job, event: unknown): void {
    if (this.isTerminal(job)) return;
    if (event === null || typeof event !== 'object' || !('type' in event)) return;
    const type = 'type' in event ? event.type : undefined;
    if ((type === 'tool_start' || type === 'tool_end') && 'toolName' in event && typeof event.toolName === 'string') {
      job.run.lastTool = event.toolName;
    } else if (type === 'state' || type === 'snapshot') {
      const state = 'state' in event ? event.state : undefined;
      if (state === 'cancelling') {
        job.run.state = 'cancelling';
      } else if ((state === 'starting' || state === 'running') && job.cancelTimer === undefined && job.run.state !== 'cancelling') {
        // 只允许向前推进状态：running 不能回退成 starting。
        if (state === 'running' || job.run.state === 'starting' || job.run.state === 'queued') job.run.state = state;
      }
      const lastTool = 'lastTool' in event ? event.lastTool : undefined;
      if (typeof lastTool === 'string') job.run.lastTool = lastTool;
    } else if (type === 'observation') {
      const record = event as { sessionPath?: unknown; nativeSessionId?: unknown; startAnchor?: unknown; endAnchor?: unknown; currentAnchor?: unknown; genesis?: unknown; coverage?: unknown };
      if (typeof record.sessionPath === 'string') {
        const patch: ObservationBinding = {
          sessionPath: record.sessionPath,
          ...(typeof record.nativeSessionId === 'string' ? { nativeSessionId: record.nativeSessionId } : {}),
          ...(typeof record.startAnchor === 'string' || record.startAnchor === null ? { startAnchor: record.startAnchor } : {}),
          ...(typeof record.endAnchor === 'string' || record.endAnchor === null ? { endAnchor: record.endAnchor } : {}),
          ...(typeof record.currentAnchor === 'string' ? { currentAnchor: record.currentAnchor } : {}),
          ...(record.genesis === true ? { genesis: true } : {}),
          coverage: record.coverage === 'session-only' ? 'session-only' : 'exact',
        };
        job.run.observation = mergeObservationBinding(job.run.observation, patch);
        job.run.revision += 1;
      }
    } else if (type === 'model') {
      const info = normalizeModelInfo((event as { modelInfo?: unknown }).modelInfo);
      if (info !== undefined) {
        const merged = mergeModelInfo(job.run.modelInfo, info);
        if (merged === undefined || JSON.stringify(merged) === JSON.stringify(job.run.modelInfo)) return;
        job.run.modelInfo = merged;
      } else {
        return;
      }
    } else if (type === 'usage') {
      const usage = 'usage' in event ? event.usage : undefined;
      if (usage !== null && typeof usage === 'object') {
        const record = usage as { input?: unknown; output?: unknown; modelRequests?: unknown };
        const next: { input?: number; output?: number; modelRequests?: number } = {};
        for (const key of ['input', 'output', 'modelRequests'] as const) {
          if (typeof record[key] === 'number') next[key] = record[key] as number;
        }
        if (Object.keys(next).length > 0) {
          const merged = { completeness: 'partial' as const, ...next };
          if (JSON.stringify(merged) === JSON.stringify(job.run.usage)) return;
          job.run.usage = merged;
        }
      }
    }
    this.emit(job);
  }

  private observeTerminalHandle(job: Job, handle: BackendHandle): void {
    void handle.result.then(
      (result) => { this.applyLateCleanup(job, result.cleanup); },
      (error) => { this.applyLateCleanup(job, cleanupFromError(error)); },
    );
  }

  private adoptPersisted(job: Job, returned: AgentRun | void): AgentRun | undefined {
    if (returned === undefined) return undefined;
    if (returned.runId !== job.run.runId || returned.attemptId !== job.run.attemptId) return undefined;
    job.run = copyRun(returned);
    return copyRun(job.run);
  }

  private applyLateCleanup(job: Job, cleanup?: 'confirmed' | 'unknown'): void {
    if (cleanup === 'confirmed' && job.pendingTerminal !== undefined) {
      // Cleanup evidence is monotonic even while the terminal outcome awaits durable persistence.
      job.pendingTerminal.cleanup = 'confirmed';
    }
    if (cleanup !== 'confirmed' || job.run.cleanup === 'confirmed' || !this.isTerminal(job)) return;
    job.run.cleanup = 'confirmed';
    job.run.revision += 1;
    let snapshot = copyRun(job.run);
    try {
      const returned = this.onPersist?.(snapshot);
      const adopted = this.adoptPersisted(job, returned);
      if (adopted !== undefined) snapshot = adopted;
    } catch {
      job.run.cleanup = 'unknown';
      job.run.revision -= 1;
      return;
    }
    try { this.emit(job, false); } catch { /* UI callbacks must not change cleanup settlement */ }
    try { this.onSettled?.(snapshot); } catch { /* UI callbacks must not change cleanup settlement */ }
    void this.releaseSlot(job, true).catch(() => undefined);
  }

  private settleFromResult(job: Job, result: BackendResult): void {
    if (job.pendingTerminal !== undefined) {
      // Keep the locked terminal intent; only merge monotonic cleanup evidence into the pending proposal.
      if (result.cleanup === 'confirmed') job.pendingTerminal.cleanup = 'confirmed';
      return;
    }
    if (this.isTerminal(job)) {
      this.applyLateCleanup(job, result.cleanup);
      return;
    }
    if (result.sessionPath !== undefined) job.run.sessionPath = result.sessionPath;
    if (result.modelInfo !== undefined) job.run.modelInfo = mergeModelInfo(job.run.modelInfo, result.modelInfo);
    const decision = decideAdoptedTerminal(job.run.state, result);
    if (decision.adoptResult) {
      job.run.output = result.output;
      job.run.structured = result.structured;
      if (result.usage !== undefined) job.run.usage = { completeness: 'partial', ...result.usage };
      if (decision.state === 'succeeded') {
        if (job.run.genericSchema === true) {
          // Generic caller schemas never derive an engineering verdict.
        } else if (result.verdict !== undefined) job.run.verdict = result.verdict;
        else if (result.structured !== undefined && isReviewRole(job.run.agentId)) {
          const verdict = reviewVerdictOf(result.structured);
          if (verdict !== undefined) job.run.verdict = verdict;
        }
      }
    }
    this.terminal(job, decision.state, result.error, result.cleanup);
  }

  private watch(job: Job, handle: BackendHandle): void {
    void (async () => {
      try {
        const result = await handle.result;
        this.settleFromResult(job, result);
      } catch (error) {
        const cleanup = cleanupFromError(error);
        if (this.isTerminal(job)) {
          this.applyLateCleanup(job, cleanup);
          return;
        }
        this.terminal(job, 'failed', error instanceof Error ? error.message : String(error), cleanup);
      } finally {
        this.releaseSlot(job);
      }
    })();
  }

  /**
   * 启动对账：admission 已提交但没有任何 run 记录的成员，重建为 unavailable 并纳入 jobs，
   * 使其可 get/list/wait/confirmCleanup，且绝不重派。
   */
  restoreAdmissionMembers(
    admissions: readonly AdmissionRecord[],
    lookup: (runId: string, attemptId: string) => AgentRun | undefined,
    storedRunIds?: ReadonlySet<string>,
  ): AgentRun[] {
    const restored: AgentRun[] = [];
    for (const admission of admissions) {
      for (const member of admission.members) {
        if (lookup(member.runId, member.initialAttemptId) !== undefined) continue;
        if (this.jobs.has(member.runId) || storedRunIds?.has(member.runId) === true) continue;
        const run = this.rebuildMissingMember(admission, member);
        this.jobs.set(run.runId, { run, settled: Promise.resolve(copyRun(run)), resolve: () => undefined, reject: () => undefined });
        restored.push(copyRun(run));
      }
    }
    return restored;
  }

  restore(runs: readonly AgentRun[]): void {
    for (const saved of runs) {
      const run = copyRun(saved);
      if (!this.jobs.has(run.runId)) {
        if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state)) {
          run.state = 'interrupted';
          run.cleanup = 'unknown';
          run.endedAt = Date.now();
          run.error = 'parent session ended before completion';
          run.revision += 1;
        }
        const { promise, resolve } = Promise.withResolvers<AgentRun>();
        resolve(copyRun(run));
        this.jobs.set(run.runId, { run, settled: promise, resolve, reject: () => undefined });
      }
      // Repeated restore calls also retry reconciled terminal resources; release/recover are token/ref idempotent.
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state)) this.releaseRestoredTerminal(run);
    }
  }

  private recordResourceIssue(runId: string, attemptId: string, resource: string, error: string): void {
    const key = `${runId}/${attemptId}`;
    const resources = this.resourceIssues.get(key) ?? new Map<string, string>();
    resources.set(resource, error);
    this.resourceIssues.set(key, resources);
  }

  private clearResourceIssue(runId: string, attemptId: string, resource: string): void {
    const key = `${runId}/${attemptId}`;
    const resources = this.resourceIssues.get(key);
    if (resources === undefined) return;
    resources.delete(resource);
    if (resources.size === 0) this.resourceIssues.delete(key);
  }

  /** Reconciliation diagnostics for terminal resources that could not be settled yet. */
  restoredCleanupDiagnostics(): ReadonlyArray<{ runId: string; attemptId: string; resource: string; error: string }> {
    const out: Array<{ runId: string; attemptId: string; resource: string; error: string }> = [];
    for (const [key, resources] of this.resourceIssues) {
      const [runId = '', attemptId = ''] = key.split('/');
      for (const [resource, error] of resources) out.push({ runId, attemptId, resource, error });
    }
    return out;
  }

  private reconcileRestoredCapacity(runId: string, attemptId: string, token: string, retriesLeft = 3): void {
    const capacity = this.capacity;
    if (capacity === undefined) return;
    const ref = { runId, attemptId };
    void capacity.releaseAsync(ref, token).then((released) => {
      if (released) {
        this.clearResourceIssue(runId, attemptId, 'capacity');
        return;
      }
      const current = capacity.get(ref);
      if (current === undefined || current.token !== token) {
        this.clearResourceIssue(runId, attemptId, 'capacity');
        return;
      }
      if (retriesLeft <= 0) {
        this.recordResourceIssue(runId, attemptId, 'capacity', 'capacity release did not remove the matching claimed slot');
        return;
      }
      this.reconcileRestoredCapacity(runId, attemptId, token, retriesLeft - 1);
    }, (error: unknown) => {
      const current = capacity.get(ref);
      if (current === undefined || current.token !== token) {
        this.clearResourceIssue(runId, attemptId, 'capacity');
        return;
      }
      if (retriesLeft <= 0) {
        this.recordResourceIssue(runId, attemptId, 'capacity', error instanceof Error ? error.message : String(error));
        return;
      }
      this.reconcileRestoredCapacity(runId, attemptId, token, retriesLeft - 1);
    });
  }

  /** Reconcile durable resources left by a terminal attempt adopted after a controller crash/restart. */
  private releaseRestoredTerminal(run: AgentRun): void {
    if (run.cleanup === 'confirmed' && this.agentDir !== undefined) {
      const leaseDir = path.join(this.agentDir, 'subagents', 'runs', run.runId, 'attempts', run.attemptId, 'lease');
      if (existsSync(path.join(leaseDir, 'controller.json'))) {
        try {
          const store = new ControllerLeaseStore(leaseDir);
          const current = store.read();
          if (current !== undefined) store.release(current.leaseId);
          this.clearResourceIssue(run.runId, run.attemptId, 'lease');
        } catch (error) {
          this.recordResourceIssue(run.runId, run.attemptId, 'lease', error instanceof Error ? error.message : String(error));
        }
      } else {
        this.clearResourceIssue(run.runId, run.attemptId, 'lease');
      }
    }
    if (run.cleanup === 'confirmed' && this.workspaces !== undefined && run.workspaceRef !== undefined && run.workspaceClaimRef !== undefined && run.sessionId !== undefined) {
      try {
        this.workspaces.recoverClaim({
          operationId: `${run.runId}-${run.attemptId}-workspace-recover`,
          ref: run.workspaceRef,
          claimRef: run.workspaceClaimRef,
          ownerRef: run.sessionId,
          evidence: { runId: run.runId, attemptId: run.attemptId, terminal: true, cleanup: 'confirmed' },
        });
        this.clearResourceIssue(run.runId, run.attemptId, 'claim');
      } catch (error) {
        this.recordResourceIssue(run.runId, run.attemptId, 'claim', error instanceof Error ? error.message : String(error));
      }
    }
    const reservation = run.reservation;
    if (this.capacity === undefined || reservation === undefined) return;
    const ref = { runId: run.runId, attemptId: run.attemptId };
    if (run.cleanup === 'confirmed') {
      const current = this.capacity.get(ref);
      if (current === undefined || current.token !== reservation.token) {
        this.clearResourceIssue(run.runId, run.attemptId, 'capacity');
        return;
      }
      this.reconcileRestoredCapacity(run.runId, run.attemptId, reservation.token);
      return;
    }
    if (this.capacity.get(ref)?.state === 'claimed') {
      void this.capacity.markUnknownAsync(ref, reservation.token, `restored terminal ${run.state} has ${run.cleanup} cleanup`).then(() => {
        this.clearResourceIssue(run.runId, run.attemptId, 'capacity');
      }, (error: unknown) => {
        this.recordResourceIssue(run.runId, run.attemptId, 'capacity', error instanceof Error ? error.message : String(error));
      });
    }
  }

  /**
   * 旧批量入口（Facade spawnMany 兼容）。必须与 admitBatch 使用同一策略：
   * 工作区准入、全局排队计数、单一 owner 语义；admission 收敛见 release-evidence 的待修项。
   */
  createMany(
    inputs: ReadonlyArray<{ agent: AgentDefinition; task: string; mode: RunMode; cwd: string; sessionId?: string | undefined; branchId?: string | undefined; sessionPath?: string | undefined; parentRunId?: string | undefined; worktreePath?: string | undefined; outputSchema?: Record<string, unknown> }>,
    onCreate?: (run: AgentRun) => void,
    admission?: { delegationId?: string; requestId?: string; requestDigest?: string },
  ): AgentRun[] {
    if (inputs.length === 0) throw new SubagentRuntimeError('batch must not be empty', 'EMPTY_BATCH');
    if (inputs.length > this.maxBatch) throw new SubagentRuntimeError(`batch exceeds maxBatch=${this.maxBatch}`, 'BATCH_TOO_LARGE');
    const mode = inputs[0]?.mode as RunMode;
    if (inputs.some((input) => input.mode !== mode)) throw new SubagentRuntimeError('batch members must share one mode', 'INVALID_BATCH');
    // 旧批量入口也走同一 admission 权威（审查 #2 / 规格审查入口收敛）。
    const request: AdmissionRequest = {
      delegationId: admission?.delegationId ?? randomUUID(),
      requestId: admission?.requestId ?? randomUUID(),
      requestDigest: admission?.requestDigest ?? digestOf({ method: 'createMany', mode, items: inputs.map((input) => ({ agent: input.agent.id, task: input.task })) }),
      goal: 'Delegated tasks',
      mode,
      owner: {
        ...(inputs[0]?.sessionId === undefined ? {} : { sessionId: inputs[0].sessionId }),
        ...(inputs[0]?.branchId === undefined ? {} : { branchId: inputs[0].branchId }),
      },
      items: inputs,
    };
    return this.admitBatch(request, onCreate).runs;
  }

  assertOwner(runId: string, sessionId: string | undefined, branches?: readonly string[]): void {
    const run = this.jobs.get(runId)?.run;
    if (run === undefined) return;
    if (sessionId === undefined || run.sessionId === undefined || run.sessionId !== sessionId) {
      throw new SubagentRuntimeError('run belongs to another session', 'FORBIDDEN');
    }
    // 分支可见性：同一 session 切到不含该 origin 的分支后不得控制/续跑。
    if (branches !== undefined && run.branchId !== undefined && !branches.includes(run.branchId)) {
      throw new SubagentRuntimeError('run is not visible on the current branch', 'FORBIDDEN');
    }
  }

  /**
   * 结果复用（H3-02）：只允许受信 SDD/API 入口传精确源证据。
   * 校验 owner/branch/attempt、禁止链式 reuse、任务/schema/agent 摘要与工作树证据一致。
   */
  reuse(source: AgentRun, owner: { sessionId?: string; branchId?: string } = {}, evidence: ReuseEvidence = {}): AgentRun {
    if (source.state !== 'succeeded') throw new SubagentRuntimeError(`run is not reusable in state ${source.state}`, 'NOT_REUSABLE');
    if (source.cleanup !== 'confirmed') throw new SubagentRuntimeError('run cleanup is not confirmed', 'NOT_REUSABLE');
    if (source.output === undefined && source.structured === undefined) throw new SubagentRuntimeError('run has no reusable result', 'NOT_REUSABLE');
    if (source.reusedFrom !== undefined) throw new SubagentRuntimeError('chained reuse is not allowed; reuse the original successful attempt', 'NOT_REUSABLE');
    if (evidence.attemptId !== undefined && evidence.attemptId !== source.attemptId) {
      throw new SubagentRuntimeError(`source attempt mismatch: expected ${evidence.attemptId}, found ${source.attemptId}`, 'NOT_REUSABLE');
    }
    const ownerSession = owner.sessionId ?? evidence.owner?.sessionId;
    if (ownerSession !== undefined && source.sessionId !== undefined && ownerSession !== source.sessionId) {
      throw new SubagentRuntimeError('source run belongs to another session', 'FORBIDDEN');
    }
    const ownerBranch = owner.branchId ?? evidence.owner?.branchId;
    if (ownerBranch !== undefined && source.branchId !== undefined && ownerBranch !== source.branchId) {
      throw new SubagentRuntimeError('source run belongs to another branch', 'NOT_REUSABLE');
    }
    const taskDigest = digestOf(normalizeTask(source.task));
    if (evidence.expectedTaskDigest !== undefined && evidence.expectedTaskDigest !== taskDigest) {
      throw new SubagentRuntimeError('source task no longer matches the requested reuse', 'NOT_REUSABLE');
    }
    const schemaDigest = digestOf(source.outputSchema ?? null);
    if (evidence.expectedSchemaDigest !== undefined && evidence.expectedSchemaDigest !== schemaDigest) {
      throw new SubagentRuntimeError('source output schema no longer matches the requested reuse', 'NOT_REUSABLE');
    }
    const agentDigest = digestOf({ agentId: source.agentId, tools: [...source.tools].sort() });
    if (evidence.expectedAgentDigest !== undefined && evidence.expectedAgentDigest !== agentDigest) {
      throw new SubagentRuntimeError('source agent snapshot no longer matches the requested reuse', 'NOT_REUSABLE');
    }
    if (source.worktreeRoot !== undefined) {
      const root = path.resolve(source.worktreeRoot);
      const worktree = source.worktreePath === undefined ? undefined : path.resolve(source.worktreePath);
      if (worktree === undefined || !existsSync(worktree) || (worktree !== root && !worktree.startsWith(`${root}${path.sep}`))) {
        throw new SubagentRuntimeError('run worktree evidence is invalid', 'NOT_REUSABLE');
      }
    }
    if (source.workspaceFingerprint === undefined) throw new SubagentRuntimeError('source workspace has no verifiable content fingerprint', 'NOT_REUSABLE');
    const current = currentWorkspaceFingerprint(source.cwd);
    if (current !== undefined && current !== source.workspaceFingerprint) {
      throw new SubagentRuntimeError('workspace content changed since the source attempt', 'NOT_REUSABLE');
    }
    if (current === undefined) throw new SubagentRuntimeError('workspace content is no longer verifiable', 'NOT_REUSABLE');
    if (source.inputPaths !== undefined && source.inputPaths.length > 0) {
      if (source.inputDigests === undefined || source.inputDigests.length !== source.inputPaths.length) {
        throw new SubagentRuntimeError('source inputs have no verifiable digest manifest', 'NOT_REUSABLE');
      }
      if (source.inputDigests.some((item, index) => item.path !== source.inputPaths?.[index])) {
        throw new SubagentRuntimeError('source input digest manifest does not match inputPaths', 'NOT_REUSABLE');
      }
      try {
        verifyStagedInputs(source.inputDigests);
      } catch (error) {
        throw new SubagentRuntimeError(`source staged inputs changed or are missing: ${error instanceof Error ? error.message : String(error)}`, 'NOT_REUSABLE');
      }
    }
    if (source.outputSchema !== undefined) {
      let payload: unknown = source.structured;
      if (payload === undefined && source.output !== undefined) {
        try { payload = JSON.parse(source.output) as unknown; } catch { payload = undefined; }
      }
      if (payload === undefined || !sdkCheckSchema(source.outputSchema, payload)) {
        throw new SubagentRuntimeError('source result does not satisfy its admitted schema', 'NOT_REUSABLE');
      }
    }
    const now = Date.now();
    const run: AgentRun = {
      runId: randomUUID(),
      attemptId: randomUUID(),
      agentId: source.agentId,
      task: source.task,
      mode: source.mode,
      state: 'succeeded',
      cwd: source.cwd,
      tools: source.tools,
      queuedAt: now,
      ...(owner.sessionId === undefined ? {} : { sessionId: owner.sessionId }),
      ...(owner.branchId === undefined ? {} : { branchId: owner.branchId }),
      startedAt: now,
      endedAt: now,
      output: source.output,
      structured: source.structured,
      ...(source.verdict === undefined ? {} : { verdict: source.verdict }),
      outputSchema: source.outputSchema,
      ...(source.inputPaths === undefined ? {} : { inputPaths: [...source.inputPaths] }),
      ...(source.inputDigests === undefined ? {} : { inputDigests: source.inputDigests.map((item) => ({ ...item })) }),
      sessionPath: source.sessionPath,
      reusedFrom: { runId: source.runId, attemptId: source.attemptId },
      reuseKey: digestOf({ sourceRun: source.runId, sourceAttempt: source.attemptId, taskDigest, schemaDigest, agentDigest, node: evidence.node ?? null }),
      usage: { completeness: 'complete', modelRequests: 0 },
      cleanup: 'confirmed',
      revision: 1,
    };
    const { promise, resolve } = Promise.withResolvers<AgentRun>();
    const job: Job = { run, settled: promise, resolve, reject: () => undefined };
    this.jobs.set(run.runId, job);
    this.emit(job);
    let snapshot = copyRun(run);
    try {
      const returned = this.onPersist?.(snapshot);
      if (returned !== undefined && returned.runId === run.runId && returned.attemptId === run.attemptId) {
        job.run = copyRun(returned);
        snapshot = copyRun(job.run);
      }
    } catch (error) {
      run.state = 'failed';
      run.error = `persist failed: ${error instanceof Error ? error.message : String(error)}`;
      run.cleanup = 'unknown';
      run.revision += 1;
      snapshot = copyRun(run);
    }
    resolve(snapshot);
    this.onSettled?.(snapshot);
    return snapshot;
  }

  async run(input: { agent: AgentDefinition; task: string; mode: RunMode; cwd: string; sessionPath?: string | undefined; parentRunId?: string | undefined; outputSchema?: Record<string, unknown> }): Promise<AgentRun> {
    const run = this.create(input);
    return this.wait(run.runId);
  }

  listFor(sessionId: string | undefined, branchId?: string | readonly string[]): AgentRun[] {
    const allowed = branchId === undefined ? undefined : new Set(Array.isArray(branchId) ? branchId : [branchId]);
    return this.list().filter((run) => run.sessionId === sessionId && (run.branchId === undefined || allowed === undefined || allowed.has(run.branchId)));
  }

  workspaceRoot(ref: { workspaceId: string; generation: number }): string | undefined {
    try { return this.workspaces?.inspect(ref).record.canonicalRoot; } catch { return undefined; }
  }

  list(): AgentRun[] {
    return [...this.jobs.values()].map((job) => copyRun(job.run)).sort((left, right) => right.queuedAt - left.queuedAt);
  }

  get(runId: string): AgentRun | undefined {
    const job = this.jobs.get(runId);
    return job === undefined ? undefined : copyRun(job.run);
  }

  hasHandle(runId: string): boolean {
    return this.jobs.get(runId)?.handle !== undefined;
  }

  private jobFor(runId: string): Job {
    const job = this.jobs.get(runId);
    if (job === undefined) throw new SubagentRuntimeError(`run not found: ${runId}`, 'RUN_NOT_FOUND');
    return job;
  }

  private exactJob(ref: ControlTarget): Job {
    const job = this.jobFor(ref.runId);
    if (job.run.attemptId !== ref.attemptId) throw new SubagentRuntimeError(`attempt mismatch for ${ref.runId}: current ${job.run.attemptId}`, 'ATTEMPT_MISMATCH');
    return job;
  }

  exact(ref: ControlTarget): AgentRun {
    return copyRun(this.exactJob(ref).run);
  }

  async waitExact(ref: { runId: string; attemptId: string }): Promise<AgentRun> {
    this.exact(ref);
    const result = await this.wait(ref.runId);
    if (result.attemptId !== ref.attemptId) throw new SubagentRuntimeError(`attempt mismatch for ${ref.runId}: current ${result.attemptId}`, 'ATTEMPT_MISMATCH');
    return result;
  }

  async cancelExact(ref: ControlTarget, observation?: ControlObservation): Promise<AgentRun> {
    const job = this.exactJob(ref);
    if (observation === undefined) return this.cancelJob(job);
    observation.onReceipt(await this.cancelWithReceipt(job, { kind: 'cancel', commandId: observation.commandId }));
    return copyRun(job.run);
  }

  async steerExact(ref: ControlTarget, text: string, observation?: ControlObservation): Promise<void> {
    const job = this.exactJob(ref);
    const handle = this.steerableHandle(job);
    if (observation === undefined) await handle.steer(text);
    else observation.onReceipt(await this.deliverControl(job, handle, { kind: 'steer', message: text, commandId: observation.commandId }));
  }

  async wait(runId: string): Promise<AgentRun> {
    const job = this.jobs.get(runId);
    if (job === undefined) throw new SubagentRuntimeError(`run not found: ${runId}`, 'RUN_NOT_FOUND');
    if (job.run.availability === 'unknown' && !this.isTerminal(job)) {
      // 非终态的 unknown 不能当作可等待结果；终态快照（含重建成员）按 unavailable 返回。
      throw new SubagentRuntimeError(`run is not available: ${runId}`, 'RUN_UNAVAILABLE');
    }
    // Subsequent waits must observe monotonic cleanup evidence rather than the first resolved snapshot.
    if (this.isTerminal(job) && job.pendingTerminal === undefined && job.terminalPendingError === undefined) {
      return copyRun(job.run);
    }
    return job.settled;
  }

  async steer(runId: string, text: string): Promise<void> {
    await this.steerableHandle(this.jobFor(runId)).steer(text);
  }

  private steerableHandle(job: Job): BackendHandle {
    if (job.run.availability === 'unknown') throw new SubagentRuntimeError('run is unavailable', 'RUN_UNAVAILABLE');
    if (job.handle === undefined || (job.run.state !== 'running' && job.run.state !== 'starting')) {
      throw new SubagentRuntimeError(`run is not steerable in state ${job.run.state}`, 'NOT_RUNNING');
    }
    return job.handle;
  }

  private async deliverControl(job: Job, handle: BackendHandle, command: AttemptControlCommand): Promise<AttemptControlOutcome> {
    try {
      if (handle.control !== undefined) return await handle.control(command);
      if (job.run.mode === 'foreground') {
        if (command.kind === 'cancel') await handle.abort();
        else await handle.steer(command.message);
        return { state: 'accepted', reason: 'LOCAL_RECEIVED' };
      }
      return { state: 'unknown', reason: 'ACK_UNAVAILABLE' };
    } catch {
      return { state: 'unknown', reason: 'ACK_UNAVAILABLE' };
    }
  }

  private async cancelWithReceipt(job: Job, command: AttemptControlCommand): Promise<AttemptControlOutcome> {
    if (job.run.availability === 'unknown') return { state: 'rejected', reason: 'RUN_UNAVAILABLE' };
    if (this.isTerminal(job)) return { state: 'rejected', reason: 'ALREADY_TERMINAL' };
    if (job.run.state === 'cancelling' || job.cancelDispatch !== undefined) return { state: 'rejected', reason: 'ALREADY_CANCELLING' };
    if (job.run.state === 'queued') {
      this.cancelQueued(job);
      return { state: 'accepted', reason: 'LOCAL_QUEUE_CANCELLED' };
    }
    const handle = job.handle;
    if (handle === undefined) {
      job.startingCancel = command;
      this.latchCancel(job);
      return { state: 'accepted', reason: 'LOCAL_CANCEL_LATCHED' };
    }
    // 与协作者取消共享执行边界；在收到可信接收证据前，不把运行状态推断为 cancelling。
    const { promise, resolve } = Promise.withResolvers<AttemptControlOutcome>();
    job.cancelDispatch = promise;
    const receipt = await this.deliverControl(job, handle, command);
    if ((receipt.state === 'accepted' || receipt.state === 'delivered') && !this.isTerminal(job)) this.latchCancel(job);
    delete job.cancelDispatch;
    resolve(receipt);
    return receipt;
  }

  confirmCleanup(runId: string): AgentRun {
    const job = this.jobs.get(runId);
    if (job === undefined) throw new SubagentRuntimeError(`run not found: ${runId}`, 'RUN_NOT_FOUND');
    if (!this.isTerminal(job)) throw new SubagentRuntimeError(`run is not terminal in state ${job.run.state}`, 'NOT_TERMINAL');
    if (job.run.cleanup === 'confirmed') return copyRun(job.run);
    const previous = job.run.cleanup;
    job.run.cleanup = 'confirmed';
    job.run.revision += 1;
    let snapshot = copyRun(job.run);
    try {
      const returned = this.onPersist?.(snapshot);
      const adopted = this.adoptPersisted(job, returned);
      if (adopted !== undefined) snapshot = adopted;
    } catch (error) {
      job.run.cleanup = previous;
      job.run.revision -= 1;
      throw new SubagentRuntimeError(`cleanup persistence failed: ${error instanceof Error ? error.message : String(error)}`, 'PERSISTENCE_FAILED');
    }
    this.emit(job, false);
    this.onSettled?.(snapshot);
    // 人工确认清理后按原 ref/token 幂等释放 retained unknown 槽（#10）。
    void this.releaseConfirmedSlot(job).catch(() => undefined);
    return snapshot;
  }

  private async releaseConfirmedSlot(job: Job): Promise<void> {
    const reservation = job.reservation ?? (job.run.reservation === undefined ? undefined : { ref: { runId: job.run.runId, attemptId: job.run.attemptId }, token: job.run.reservation.token });
    if (this.capacity === undefined || reservation === undefined) {
      const workspaceReleased = this.releaseWorkspace(job);
      job.slotReleased = workspaceReleased;
      if (workspaceReleased) this.pendingReleases.delete(job.run.runId);
      else this.scheduleReleaseRetry(job);
      this.pump();
      return;
    }
    try {
      await this.capacity.releaseAsync(reservation.ref, reservation.token);
      const workspaceReleased = this.releaseWorkspace(job);
      job.slotReleased = workspaceReleased;
      if (workspaceReleased) this.pendingReleases.delete(job.run.runId);
      else this.scheduleReleaseRetry(job);
      this.pump();
    } catch {
      this.scheduleReleaseRetry(job);
    }
  }

  async cancel(runId: string): Promise<AgentRun> {
    return this.cancelJob(this.jobFor(runId));
  }

  private cancelQueued(job: Job): void {
    const index = this.queue.indexOf(job);
    if (index >= 0) this.queue.splice(index, 1);
    this.terminal(job, 'cancelled');
  }

  private latchCancel(job: Job): void {
    job.run.state = 'cancelling';
    job.cancelTimer ??= setTimeout(() => {
      if (!this.isTerminal(job)) this.terminal(job, 'interrupted', 'cancel timeout; process cleanup is unconfirmed');
    }, this.cancelTimeoutMs);
    this.emit(job);
  }

  private async cancelJob(job: Job): Promise<AgentRun> {
    if (job.run.availability === 'unknown') throw new SubagentRuntimeError('run is unavailable', 'RUN_UNAVAILABLE');
    if (this.isTerminal(job)) return copyRun(job.run);
    if (job.run.state === 'queued') {
      this.cancelQueued(job);
      return copyRun(job.run);
    }
    if (job.cancelDispatch !== undefined) {
      const receipt = await job.cancelDispatch;
      return receipt.state === 'accepted' || receipt.state === 'delivered' ? job.settled : copyRun(job.run);
    }
    if (job.cancelTimer !== undefined) return job.handle === undefined ? copyRun(job.run) : job.settled;
    const handle = job.handle;
    this.latchCancel(job);
    if (handle === undefined) return copyRun(job.run);
    // 旧包装仍等待原 attempt 的结果或取消超时，不替换 job，也不重复 abort。
    try { void handle.abort().catch(() => undefined); } catch { /* 等待取消超时 */ }
    return job.settled;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((job) => {
      if (job.run.mode === 'background' && (job.run.state === 'starting' || job.run.state === 'running')) return Promise.resolve();
      return this.cancelJob(job).catch(() => undefined);
    }));
  }

  /** 启动栅栏单次校验：异常不外抛；仅短暂锁竞争标记为可重试。 */
  private verifySlotFenceOnce(job: Job): { ok: true } | { ok: false; retryable: boolean; error: string } {
    if (job.reservation === undefined || this.capacity === undefined) return { ok: true };
    try {
      return this.capacity.verify({ runId: job.run.runId, attemptId: job.run.attemptId }, job.reservation.token)
        ? { ok: true }
        : { ok: false, retryable: false, error: `${FAILURE_CODES.slotFenceLost}: reservation no longer owned at start` };
    } catch (error) {
      const detail = capacityErrorDetail(error);
      if (classifyCapacityReserveFailure(error) === 'retry-lock') return { ok: false, retryable: true, error: `${FAILURE_CODES.slotFenceLost}: ${detail}` };
      return { ok: false, retryable: false, error: `${FAILURE_CODES.slotFenceLost}: ${detail}` };
    }
  }

  /** 启动栅栏锁竞争：有界退避重试；等待期间取消/终态立即停止。 */
  private async retrySlotFence(job: Job): Promise<{ ok: true } | { ok: false; error: string } | { ok: false; cancelled: true }> {
    const deadline = Date.now() + FENCE_WAIT_BUDGET_MS;
    let delay = FENCE_RETRY_MIN_MS;
    for (;;) {
      if (this.isFenceAborted(job)) return { ok: false, cancelled: true };
      if (Date.now() >= deadline) {
        return { ok: false, error: `${FAILURE_CODES.slotFenceLost}: runtime lock busy while verifying reservation` };
      }
      await sleepMs(delay);
      delay = Math.min(delay * 2, FENCE_RETRY_MAX_MS);
      if (this.isFenceAborted(job)) return { ok: false, cancelled: true };
      const next = this.verifySlotFenceOnce(job);
      if (next.ok) return { ok: true };
      if (!next.retryable) return { ok: false, error: next.error };
    }
  }

  private isFenceAborted(job: Job): boolean {
    return this.isTerminal(job) || job.run.state === 'cancelling';
  }

  /** 尚未启动 Backend 的取消/终态：按未执行事实释放资源，不产生执行。 */
  private settleCancelledBeforeStart(job: Job): void {
    job.run.startedAt = undefined;
    this.releaseWorkspace(job, true);
    if (!this.isTerminal(job)) this.terminal(job, 'cancelled', undefined, 'confirmed');
  }

  private async releaseSlot(job: Job, fromRetry = false): Promise<void> {
    // Keep exact execution resources while a terminal outcome is pending authoritative persistence.
    if (job.pendingTerminal !== undefined) {
      job.slotReleaseDeferred = true;
      return;
    }
    if (job.activeReleased !== true) {
      job.activeReleased = true;
      this.active -= 1;
    }
    if (job.slotReleased === true && !(fromRetry && job.run.cleanup === 'confirmed')) {
      // 已保留 unknown 的槽不能被普通重试释放；确认清理后的显式释放允许重试。
      this.pump();
      return;
    }
    const reservation = job.reservation;
    if (reservation === undefined || this.capacity === undefined) {
      const workspaceReleased = this.releaseWorkspace(job);
      job.slotReleased = workspaceReleased;
      if (workspaceReleased) this.pendingReleases.delete(job.run.runId);
      else this.scheduleReleaseRetry(job);
      this.pump();
      return;
    }
    const neverStarted = job.run.startedAt === undefined;
    const confirmed = job.run.cleanup === 'confirmed';
    try {
      if (neverStarted || confirmed) {
        await this.capacity.releaseAsync(reservation.ref, reservation.token);
      } else {
        await this.capacity.markUnknownAsync(reservation.ref, reservation.token, `cleanup ${job.run.cleanup} after ${job.run.state}`);
      }
      const workspaceReleased = this.releaseWorkspace(job);
      job.slotReleased = workspaceReleased;
      if (workspaceReleased) this.pendingReleases.delete(job.run.runId);
      else this.scheduleReleaseRetry(job);
    } catch {
      // 锁竞争/IO 失败：保留未释放状态，稍后只重试该 job；不得让异常从 finally 逃逸。
      this.scheduleReleaseRetry(job);
    }
    if (!fromRetry) this.pump();
  }

  private releaseWorkspace(job: Job, force = false): boolean {
    if (this.workspaces === undefined || job.run.workspaceRef === undefined) return true;
    if (!force && job.run.cleanup !== 'confirmed') return true;
    try {
      if (job.workspaceClaim !== undefined) {
        this.workspaces.releaseAccess({ operationId: `${job.run.runId}-${job.run.attemptId}-workspace-release`, ref: job.run.workspaceRef, claimToken: job.workspaceClaim.token });
        this.clearResourceIssue(job.run.runId, job.run.attemptId, 'claim');
        return true;
      }
      // 重新附着/恢复的 attempt 没有内存 token：仅在终态且清理已证实时按精确 attempt 证据回收。
      if (job.run.workspaceClaimRef === undefined || job.run.sessionId === undefined) return true;
      if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.run.state) || job.run.cleanup !== 'confirmed') return true;
      this.workspaces.recoverClaim({
        operationId: `${job.run.runId}-${job.run.attemptId}-workspace-recover`,
        ref: job.run.workspaceRef,
        claimRef: job.run.workspaceClaimRef,
        ownerRef: job.run.sessionId,
        evidence: { runId: job.run.runId, attemptId: job.run.attemptId, terminal: true, cleanup: 'confirmed' },
      });
      this.clearResourceIssue(job.run.runId, job.run.attemptId, 'claim');
      return true;
    } catch (error) {
      this.recordResourceIssue(job.run.runId, job.run.attemptId, 'claim', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /** 当前因运行时锁竞争而等待的排队任务诊断（无竞争时为空）。 */
  capacityDiagnostics(): readonly CapacityContentionDiagnostic[] {
    return [...this.capacityContention.values()].map((entry) => ({ ...entry }));
  }

  private recordCapacityContention(job: Job, delayMs: number): void {
    const existing = this.capacityContention.get(job.run.runId);
    this.capacityContention.set(job.run.runId, {
      runId: job.run.runId,
      attemptId: job.run.attemptId,
      attempts: (existing?.attempts ?? 0) + 1,
      since: existing?.since ?? Date.now(),
      nextDelayMs: delayMs,
      code: FAILURE_CODES.lockHeld,
      recovery: describeFailure(FAILURE_CODES.lockHeld).action,
    });
  }

  private scheduleCapacityRetry(delayMs: number): void {
    if (this.capacityTimer !== undefined) return;
    this.capacityTimer = setTimeout(() => {
      this.capacityTimer = undefined;
      this.pump();
    }, delayMs);
  }

  private nextCapacityRetryDelay(): number {
    const delay = this.capacityRetryDelayMs;
    this.capacityRetryDelayMs = Math.min(delay * 2, CAPACITY_POLL_MS);
    return delay;
  }

  private scheduleReleaseRetry(job: Job): void {
    // 只重试"确实待释放"的 job，绝不影响仍在运行的任务。
    this.pendingReleases.set(job.run.runId, job);
    if (this.releaseTimer !== undefined) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      const pending = [...this.pendingReleases.values()];
      void Promise.all(pending.map((entry) => this.releaseSlot(entry, true).catch(() => undefined))).then(() => {
        if (this.pendingReleases.size > 0) this.scheduleReleaseRetry(pending[0] as Job);
      });
    }, 250);
    this.releaseTimer.unref?.();
  }

  private pump(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const job = this.queue[0];
      if (job === undefined) return;
      let reservation: Reservation | undefined;
      if (this.capacity !== undefined) {
        try {
          reservation = this.capacity.reserve({ runId: job.run.runId, attemptId: job.run.attemptId });
        } catch (error) {
          if (classifyCapacityReserveFailure(error) === 'retry-lock') {
            // 短暂跨进程锁竞争：保持 queued，短退避重试，不当作容量耗尽。
            const delayMs = this.nextCapacityRetryDelay();
            this.recordCapacityContention(job, delayMs);
            this.scheduleCapacityRetry(delayMs);
            return;
          }
          // 不可恢复的容量故障不能被当作"槽位已满"静默轮询。
          this.queue.shift();
          this.capacityRetryDelayMs = CAPACITY_RETRY_MIN_MS;
          this.terminal(job, 'failed', `${FAILURE_CODES.capacityFailed}: ${capacityErrorDetail(error)}`);
          continue;
        }
        if (reservation === undefined) {
          // 无可用槽：保持 queued，慢轮询等待其它进程释放（不忙轮询）。
          this.scheduleCapacityRetry(CAPACITY_POLL_MS);
          return;
        }
        this.capacityRetryDelayMs = CAPACITY_RETRY_MIN_MS;
        this.capacityContention.delete(job.run.runId);
      }
      if (reservation !== undefined) {
        job.reservation = reservation;
        job.run.reservation = { slot: reservation.slot, token: reservation.token };
      }
      this.queue.shift();
      this.active += 1;
      const running = this.execute(job);
      running.catch((error) => {
        // 兜底：从 execute 逃逸的异常不得成为未处理 rejection，也不得让任务悬挂。
        this.terminal(job, 'failed', `${FAILURE_CODES.executionFailed}: ${error instanceof Error ? error.message : String(error)}`);
      });
      running.finally(() => {
        void this.releaseSlot(job).catch(() => undefined);
      }).catch(() => undefined);
    }
  }

  private verifyRunInputs(run: AgentRun): string | undefined {
    const paths = run.inputPaths ?? [];
    if (paths.length > 0 && run.inputDigests === undefined) return 'input paths have no verifiable digest manifest';
    if (run.inputDigests === undefined) return undefined;
    if (paths.length !== run.inputDigests.length || run.inputDigests.some((item, index) => item.path !== paths[index])) {
      return 'input digest manifest does not match inputPaths';
    }
    try {
      verifyStagedInputs(run.inputDigests);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private async execute(job: Job): Promise<void> {
    if (this.isTerminal(job) || job.agent === undefined) return;
    if (job.revalidateAgent !== undefined) {
      let currentDigest: string;
      try { currentDigest = job.revalidateAgent(); } catch (error) {
        job.run.startedAt = undefined;
        job.run.usage = { completeness: 'unknown' };
        this.terminal(job, 'failed', `ROLE_DRIFT: ${error instanceof Error ? error.message : String(error)}`, 'confirmed');
        return;
      }
      if (job.run.agentDigest !== undefined && currentDigest !== job.run.agentDigest) {
        job.run.startedAt = undefined;
        job.run.usage = { completeness: 'unknown' };
        this.terminal(job, 'failed', 'ROLE_DRIFT: agent digest changed after admission', 'confirmed');
        return;
      }
    }
    const inputProblem = this.verifyRunInputs(job.run);
    if (inputProblem !== undefined) {
      job.run.startedAt = undefined;
      this.terminal(job, 'failed', `INPUT_TAMPERED: ${inputProblem}`, 'confirmed');
      return;
    }
    if (this.verifyOwnerGeneration !== undefined && job.run.sessionId !== undefined) {
      const rejection = this.verifyOwnerGeneration(job.run.sessionId, job.run.ownerGeneration ?? 1);
      if (rejection !== undefined) {
        job.run.startedAt = undefined;
        this.terminal(job, 'failed', `OWNER_GENERATION_CHANGED: ${rejection}`, 'confirmed');
        return;
      }
    }
    job.run.state = 'starting';
    job.run.startedAt = Date.now();
    this.emit(job);
    if (this.workspaces !== undefined && job.run.workspaceRef !== undefined) {
      try {
        const access = job.agent !== undefined && isMutatingAgent(job.agent) ? 'write' : 'read';
        const claim = this.workspaces.acquireAccess({
          operationId: `${job.run.runId}-${job.run.attemptId}-workspace`,
          ref: job.run.workspaceRef,
          access: job.run.access ?? access,
          ownerRef: job.run.sessionId ?? 'unknown-session',
          controllerGeneration: job.run.ownerGeneration ?? 1,
          subjectRef: `${job.run.runId}/${job.run.attemptId}`,
        }, {
          authorize: () => {
            if (this.verifyOwnerGeneration === undefined || job.run.sessionId === undefined) return;
            const rejection = this.verifyOwnerGeneration(job.run.sessionId, job.run.ownerGeneration ?? 1);
            if (rejection !== undefined) throw new SubagentRuntimeError(`owner fence changed: ${rejection}`, 'OWNER_GENERATION_CHANGED');
          },
        });
        job.workspaceClaim = claim;
        job.run.workspaceClaimRef = claim.claim.claimRef;
      } catch (error) {
        job.run.startedAt = undefined;
        job.run.cleanup = 'confirmed';
        this.releaseWorkspace(job, true);
        this.terminal(job, 'failed', `WORKSPACE_CLAIM_FAILED: ${error instanceof Error ? error.message : String(error)}`, 'confirmed');
        return;
      }
    }
    try {
      // 启动前必须完成必要持久化；失败则零执行（审查 #3）。
      this.onBeforeStart?.(copyRun(job.run));
    } catch (error) {
      job.run.startedAt = undefined;
      this.releaseWorkspace(job, true);
      this.terminal(job, 'failed', `PERSISTENCE_FAILED: ${error instanceof Error ? error.message : String(error)}`, 'confirmed');
      return;
    }
    const fence = this.verifySlotFenceOnce(job);
    if (!fence.ok) {
      const settledFence = fence.retryable ? await this.retrySlotFence(job) : fence;
      if ('cancelled' in settledFence) {
        this.settleCancelledBeforeStart(job);
        return;
      }
      if (!settledFence.ok) {
        // 尚未启动执行：按未执行事实处理容量与工作区资源。
        job.run.startedAt = undefined;
        this.releaseWorkspace(job, true);
        this.terminal(job, 'failed', settledFence.error, 'confirmed');
        return;
      }
    }
    if (this.isFenceAborted(job)) {
      this.settleCancelledBeforeStart(job);
      return;
    }
    try {
      const handle = await this.backend.start({
        runId: job.run.runId,
        attemptId: job.run.attemptId,
        agent: job.agent,
        task: job.run.task,
        mode: job.run.mode,
        cwd: job.run.cwd,
        ...(job.run.sessionPath === undefined ? {} : { sessionPath: job.run.sessionPath }),
        ...(job.run.outputSchema === undefined ? {} : { outputSchema: job.run.outputSchema }),
        ...(job.run.genericSchema === true ? { genericSchema: true } : {}),
        ...(job.run.inputPaths === undefined ? {} : { inputPaths: job.run.inputPaths }),
        ...(job.run.workspaceRef === undefined || this.workspaces === undefined ? {} : { allowedRoots: [this.workspaces.inspect(job.run.workspaceRef).record.canonicalRoot] }),
        ...(job.reservation === undefined ? {} : { reservation: { token: job.reservation.token } }),
        onTool: (toolName, phase) => {
          if (this.isTerminal(job)) return;
          if (phase === 'start') job.run.lastTool = toolName;
          this.emit(job);
        },
        onUsage: (usage) => {
          if (this.isTerminal(job)) return;
          job.run.usage = { completeness: 'partial', ...usage };
          this.emit(job);
        },
        onModelInfo: (info) => {
          if (this.isTerminal(job)) return;
          const merged = mergeModelInfo(job.run.modelInfo, info);
          if (merged === undefined) return;
          job.run.modelInfo = merged;
          this.emit(job);
        },
        onObservation: (binding) => {
          if (this.isTerminal(job)) return;
          job.run.observation = binding;
          job.run.revision += 1;
          try { this.onObservation?.(copyRun(job.run)); } catch { /* 可选观测失败不得影响执行 */ }
          this.emit(job);
        },
      });
      job.handle = handle;
      handle.subscribe?.((event) => this.applyRemoteEvent(job, event));
      if (this.isTerminal(job)) {
        if (job.startingCancel !== undefined) {
          void this.deliverControl(job, handle, job.startingCancel).catch(() => undefined);
        } else {
          try { void handle.abort().catch(() => undefined); } catch { /* late handle cannot resume execution */ }
        }
        // Even after a terminal cancel timeout, keep consuming cleanup proof from this exact handle.
        this.observeTerminalHandle(job, handle);
        return;
      }
      if ((job.run.state as RunState) === 'cancelling') {
        if (job.startingCancel !== undefined) void this.deliverControl(job, handle, job.startingCancel);
        else try { await handle.abort(); } catch { /* 等待结果或取消超时 */ }
      } else {
        job.run.state = 'running';
        this.emit(job);
      }
      const result = await handle.result;
      this.settleFromResult(job, result);
    } catch (error) {
      const cleanup = cleanupFromError(error);
      if (this.isTerminal(job)) {
        this.applyLateCleanup(job, cleanup);
        return;
      }
      this.terminal(job, 'failed', error instanceof Error ? error.message : String(error), cleanup);
    }
  }

  private finishTerminal(job: Job, snapshot: AgentRun): void {
    if (job.terminalRetryTimer !== undefined) {
      clearTimeout(job.terminalRetryTimer);
      job.terminalRetryTimer = undefined;
    }
    job.pendingTerminal = undefined;
    job.terminalRetryAttempts = undefined;
    const deferredRelease = job.slotReleaseDeferred === true;
    job.slotReleaseDeferred = false;
    job.run = copyRun(snapshot);
    const final = copyRun(job.run);
    if (job.terminalPendingError !== undefined) {
      job.terminalPendingError = undefined;
      job.settled = Promise.resolve(copyRun(final));
    }
    job.resolve(final);
    try { this.emit(job, false); } catch { /* UI callbacks must not change run settlement */ }
    try { this.onSettled?.(copyRun(final)); } catch { /* UI callbacks must not change run settlement */ }
    if (deferredRelease) void this.releaseSlot(job).catch(() => undefined);
  }

  private rejectPendingTerminal(job: Job, error: SubagentRuntimeError, retryLater: boolean): void {
    void job.settled.catch(() => undefined);
    job.terminalPendingError = error;
    job.reject(error);
    if (retryLater) {
      if (job.terminalRetryTimer !== undefined) clearTimeout(job.terminalRetryTimer);
      const timer = setTimeout(() => {
        job.terminalRetryTimer = undefined;
        if (job.pendingTerminal === undefined || this.isTerminal(job)) return;
        this.commitTerminalProposal(job, job.pendingTerminal, 0);
      }, MAX_TERMINAL_SLOW_RETRY_MS);
      timer.unref?.();
      job.terminalRetryTimer = timer;
    }
  }

  private scheduleTerminalRetry(job: Job, desired: AgentRun, attempt: number): void {
    job.pendingTerminal = copyRun(desired);
    job.terminalRetryAttempts = attempt;
    if (job.terminalRetryTimer !== undefined) clearTimeout(job.terminalRetryTimer);
    const delay = Math.min(25 * (2 ** Math.min(attempt - 1, 6)), MAX_TERMINAL_SLOW_RETRY_MS);
    job.terminalRetryTimer = setTimeout(() => {
      job.terminalRetryTimer = undefined;
      if (job.pendingTerminal === undefined || this.isTerminal(job)) return;
      this.commitTerminalProposal(job, job.pendingTerminal, attempt);
    }, delay);
  }

  private commitTerminalProposal(job: Job, desired: AgentRun, attempt: number): void {
    job.pendingTerminal = copyRun(desired);
    let returned: AgentRun | void;
    try {
      let proposal = copyRun(desired);
      returned = this.onPersist?.(proposal);
      for (let rebase = 0; returned !== undefined && !isTerminalRunState(returned.state) && rebase < 3; rebase += 1) {
        // The rebase must target the authority's current revision so expectedRevision CAS can succeed.
        proposal = { ...copyRun(desired), revision: returned.revision + 1 };
        returned = this.onPersist?.(copyRun(proposal));
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const code = errorCodeOf(error);
      if (code === FAILURE_CODES.durabilityUncertain) {
        // rename 已提交（磁盘已是该终态）：不改写执行结论，只追加持久性未确认标记，且不降级 confirmed cleanup。
        const marker = `${FAILURE_CODES.durabilityUncertain}: ${detail}`;
        const final = copyRun(desired);
        final.error = final.error === undefined ? marker : `${final.error}; ${marker}`;
        this.finishTerminal(job, final);
        return;
      }
      if (attempt < MAX_TERMINAL_PERSIST_ATTEMPTS) {
        this.scheduleTerminalRetry(job, desired, attempt + 1);
        return;
      }
      this.rejectPendingTerminal(
        job,
        new SubagentRuntimeError(`PERSISTENCE_PENDING: terminal outcome was not persisted: ${detail}`, 'PERSISTENCE_PENDING', code ?? undefined),
        true,
      );
      return;
    }
    if (returned !== undefined) {
      if (isTerminalRunState(returned.state)) {
        const adopted = this.adoptPersisted(job, returned);
        this.finishTerminal(job, adopted ?? copyRun(job.run));
        return;
      }
      // Never resolve a non-terminal authority as settled; report an explicit pending failure.
      this.rejectPendingTerminal(
        job,
        new SubagentRuntimeError(`PERSISTENCE_PENDING: terminal outcome was reduced to authoritative state ${returned.state}`, 'PERSISTENCE_PENDING'),
        false,
      );
      return;
    }
    // No durable callback configured: preserve in-memory terminal settlement semantics.
    this.finishTerminal(job, desired);
  }

  private terminal(job: Job, state: RunState, error?: string, cleanup?: RunCleanup): void {
    if (this.isTerminal(job) || job.pendingTerminal !== undefined) return;
    this.capacityContention.delete(job.run.runId);
    clearTimeout(job.cancelTimer);
    const desired = copyRun(job.run);
    desired.state = state;
    desired.endedAt = Date.now();
    // A job that never got past admission (startedAt undefined) owns no execution resources.
    desired.cleanup = cleanup ?? (state === 'succeeded' || desired.startedAt === undefined ? 'confirmed' : 'unknown');
    if (error !== undefined) desired.error = error;
    if (state === 'succeeded') {
      desired.workspaceFingerprint = currentWorkspaceFingerprint(desired.cwd);
    }
    desired.revision += 1;
    if (this.onPersist === undefined) {
      this.finishTerminal(job, desired);
      return;
    }
    this.commitTerminalProposal(job, desired, 0);
  }

  private isTerminal(job: Job): boolean {
    return isTerminalRunState(job.run.state);
  }

  private emit(job: Job, bumpRevision = true): void {
    if (bumpRevision) job.run.revision += 1;
    const snapshot = copyRun(job.run);
    try { this.onUpdate?.(snapshot); } catch { /* UI callbacks must not change run state */ }
    if (this.attemptListeners.size === 0) return;
    const key = `${job.run.runId}\u0000${job.run.attemptId}`;
    for (const entry of this.attemptListeners) {
      if (entry.refs.size > 0 && !entry.refs.has(key)) continue;
      try { entry.listener(snapshot); } catch { /* observation errors must not affect execution */ }
    }
  }

  /**
   * 精确 attempt 观察：先取初始快照，再按 revision 收事件。
   * listener 始终收到只读副本；返回的函数可重复调用。
   */
  subscribeAttempts(
    refs: readonly { runId: string; attemptId: string }[],
    listener: (run: AgentRun) => void,
  ): () => void {
    const keys = new Set(refs.map((ref) => `${ref.runId}\u0000${ref.attemptId}`));
    const entry = { refs: keys, listener };
    this.attemptListeners.add(entry);
    const initial = keys.size === 0 ? [...this.jobs.values()] : refs.map((ref) => {
      const job = this.jobs.get(ref.runId);
      return job !== undefined && job.run.attemptId === ref.attemptId ? job : undefined;
    }).filter((job): job is Job => job !== undefined && keys.has(`${job.run.runId}\u0000${job.run.attemptId}`));
    for (const job of initial) {
      try { listener(copyRun(job.run)); } catch { /* observation errors must not affect execution */ }
    }
    return () => { this.attemptListeners.delete(entry); };
  }

  /** 观察任意当前 attempt（Dashboard/HUD 需要跟随新出现的成员）。 */
  subscribeAllAttempts(listener: (run: AgentRun) => void): () => void {
    return this.subscribeAttempts([], listener);
  }
}
