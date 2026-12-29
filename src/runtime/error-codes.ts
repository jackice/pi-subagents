export type FailureCategory = 'persistence' | 'capacity' | 'lock' | 'workspace' | 'protocol' | 'evidence' | 'input' | 'unknown';

export interface FailureRule {
  category: FailureCategory;
  /** 是否存在明确的恢复路径（重试、离线修复或人工步骤）。 */
  recoverable: boolean;
  /** 可执行的下一步建议。 */
  action: string;
}

export interface FailureDiagnostic extends FailureRule {
  code: string;
}

/** 关键故障错误码：对外稳定的诊断码。 */
export const FAILURE_CODES = {
  capacityFailed: 'CAPACITY_FAILED',
  runtimeBusy: 'RUNTIME_BUSY',
  lockHeld: 'LOCK_HELD',
  persistenceFailed: 'PERSISTENCE_FAILED',
  storageError: 'STORAGE_ERROR',
  durabilityUncertain: 'DURABILITY_UNCERTAIN',
  workspaceClaimFailed: 'WORKSPACE_CLAIM_FAILED',
  slotFenceLost: 'SLOT_FENCE_LOST',
  roleDrift: 'ROLE_DRIFT',
  queueFull: 'QUEUE_FULL',
  admissionConflict: 'ADMISSION_CONFLICT',
  operationConflict: 'OPERATION_CONFLICT',
  evidenceInvalid: 'EVIDENCE_INVALID',
  executionFailed: 'EXECUTION_FAILED',
  lockOwnerAlive: 'LOCK_OWNER_ALIVE',
  liveExecutor: 'LIVE_EXECUTOR',
  lockIdentityUnreadable: 'LOCK_IDENTITY_UNREADABLE',
} as const;

const RULES: Readonly<Record<string, FailureRule>> = {
  CAPACITY_FAILED: { category: 'capacity', recoverable: true, action: 'check capacity slot files and agentDir I/O, then rerun' },
  RUNTIME_BUSY: { category: 'lock', recoverable: true, action: 'retry after the active runtime lock holder finishes' },
  LOCK_HELD: { category: 'lock', recoverable: true, action: 'retry after the active runtime lock holder finishes' },
  LOCK_OWNER_ALIVE: { category: 'lock', recoverable: true, action: 'wait for the live writer to finish; do not run offline repair yet' },
  LIVE_EXECUTOR: { category: 'lock', recoverable: true, action: 'wait for the live executor to finish; do not run offline repair yet' },
  LOCK_IDENTITY_UNREADABLE: { category: 'lock', recoverable: true, action: 'stop every Pi/Runner, then pi-subagents-repair --apply --offline-confirm --force-unknown-lock' },
  PERSISTENCE_FAILED: { category: 'persistence', recoverable: true, action: 'check disk space and permissions, then run /subagents doctor before retrying' },
  STORAGE_ERROR: { category: 'persistence', recoverable: true, action: 'run /subagents doctor and inspect quarantine' },
  DURABILITY_UNCERTAIN: { category: 'persistence', recoverable: true, action: 'verify the persisted record and result evidence before retrying' },
  WORKSPACE_CLAIM_FAILED: { category: 'workspace', recoverable: true, action: 'inspect the workspace claim and release it after confirming cleanup' },
  SLOT_FENCE_LOST: { category: 'capacity', recoverable: true, action: 'run /subagents doctor and offline repair before rerunning' },
  ROLE_DRIFT: { category: 'protocol', recoverable: true, action: 'reload the agent definition and create a new run' },
  QUEUE_FULL: { category: 'capacity', recoverable: true, action: 'wait for queued runs to finish before submitting' },
  ADMISSION_CONFLICT: { category: 'protocol', recoverable: true, action: 'reuse the original requestId and digest, or create a new requestId' },
  OPERATION_CONFLICT: { category: 'protocol', recoverable: true, action: 'reuse the original operation digest, or create a new operationId' },
  EVIDENCE_INVALID: { category: 'evidence', recoverable: true, action: 'collect fresh cleanup evidence before --confirm-cleanup' },
  EXECUTION_FAILED: { category: 'protocol', recoverable: true, action: 'inspect the failure details and rerun after fixing the cause' },
  CONTROL_UNREADABLE: { category: 'persistence', recoverable: true, action: 'run /subagents doctor and offline repair to settle the control record' },
  CONTROL_INVALID: { category: 'persistence', recoverable: true, action: 'run /subagents doctor and offline repair to settle the control record' },
  CONTROL_TARGET_UNVERIFIED: { category: 'protocol', recoverable: true, action: 'verify the target process/attempt identity before repairing' },
  CONTROL_TARGET_ALIVE: { category: 'lock', recoverable: true, action: 'wait for the live control target to finish before repairing' },
  PREPARED_OPERATION_UNREADABLE: { category: 'persistence', recoverable: true, action: 'run /subagents doctor and offline repair to settle the prepared operation' },
  WORKSPACE_CLAIM_UNREADABLE: { category: 'workspace', recoverable: true, action: 'run /subagents doctor and offline repair to reconcile workspace claims' },
  WORKSPACE_CLAIMS_PRESENT: { category: 'workspace', recoverable: true, action: 'confirm workspace cleanup before releasing claims' },
};

const PREFIX_RULES: ReadonlyArray<[string, FailureRule]> = [
  ['CORRUPT_', { category: 'persistence', recoverable: true, action: 'run /subagents doctor and inspect quarantine before retrying' }],
  ['UNSAFE_', { category: 'input', recoverable: false, action: 'fix the unsafe path or record; do not delete evidence' }],
  ['INVALID_', { category: 'input', recoverable: false, action: 'fix the request or persisted input before retrying' }],
];

/** 从错误对象提取稳定错误码（不依赖具体错误类）。 */
export function errorCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export function describeFailure(code: string | undefined): FailureDiagnostic {
  const key = code === undefined || code.length === 0 ? 'UNKNOWN' : code;
  const exact = RULES[key];
  if (exact !== undefined) return { code: key, ...exact };
  for (const [prefix, rule] of PREFIX_RULES) {
    if (key.startsWith(prefix)) return { code: key, ...rule };
  }
  return { code: key, category: 'unknown', recoverable: false, action: 'run /subagents doctor and collect logs before retrying' };
}

/** doctor blocker 行：`CODE:detail [category, recoverable] → action`。 */
export function formatFailureDiagnostic(value: string): string {
  const code = value.split(':', 1)[0];
  const diagnostic = describeFailure(code);
  return `${value} [${diagnostic.category}${diagnostic.recoverable ? ', recoverable' : ''}] → ${diagnostic.action}`;
}

/** 容量故障细节：保留 errno 码，便于日志与诊断定位。 */
export function capacityErrorDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = errorCodeOf(error);
  return code === undefined || message.includes(code) ? message : `${code}: ${message}`;
}
