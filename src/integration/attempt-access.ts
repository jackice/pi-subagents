import { SubagentRuntimeError, type AgentRun } from '../runtime/subagent-service.ts';
import { ROOT_ANCHOR } from '../runtime/identity.ts';
import type { OwnerStore } from '../storage/owner-store.ts';
import type { ControlTarget } from '../storage/control-store.ts';

interface SessionScopeReader {
  getSessionId(): string;
  getBranch(): readonly { id: string }[];
  getLeafId(): string | null;
}

export interface AttemptScope {
  readonly sessionId: string;
  readonly branches: ReadonlySet<string>;
  readonly leaf: string | null;
}

export function currentAttemptScope(manager: Partial<SessionScopeReader> | undefined): AttemptScope | undefined {
  const sessionId = manager?.getSessionId?.();
  if (sessionId === undefined || sessionId.length === 0 || manager?.getBranch === undefined) return undefined;
  const leaf = manager.getLeafId?.() ?? null;
  const branches = new Set(manager.getBranch().map((entry) => entry.id));
  if (leaf !== null) branches.add(leaf);
  branches.add(ROOT_ANCHOR);
  return { sessionId, branches, leaf };
}

type AttemptOwner = Pick<AgentRun, 'sessionId' | 'branchId'>;

export function isVisibleAttempt(identity: AttemptOwner, scope: AttemptScope | undefined): boolean {
  return scope !== undefined && identity.sessionId === scope.sessionId && identity.branchId !== undefined && scope.branches.has(identity.branchId);
}

export function requireAttemptScope(scope: AttemptScope | undefined): AttemptScope {
  if (scope === undefined) throw new SubagentRuntimeError('no authorized session branch', 'FORBIDDEN');
  return scope;
}

export function assertVisibleAttempt(attempt: AttemptOwner, scope: AttemptScope | undefined): void {
  if (!isVisibleAttempt(attempt, scope)) throw new SubagentRuntimeError('attempt is outside the current session branch', 'FORBIDDEN');
}

export function listVisibleAttempts(service: { list(): AgentRun[] }, scope: AttemptScope | undefined): AgentRun[] {
  return scope === undefined ? [] : service.list().filter((run) => isVisibleAttempt(run, scope));
}

export function resolveVisibleAttempt(
  scope: AttemptScope | undefined,
  request: { runId: string; attemptId?: string },
  getCurrent: (runId: string) => AgentRun | undefined,
  getStored?: (ref: ControlTarget) => AgentRun | undefined,
): AgentRun {
  requireAttemptScope(scope);
  const current = getCurrent(request.runId);
  const attemptId = request.attemptId;
  const target = attemptId === undefined || current?.attemptId === attemptId
    ? current
    : getStored?.({ runId: request.runId, attemptId });
  if (target?.runId !== request.runId || (attemptId !== undefined && target.attemptId !== attemptId)) {
    if (attemptId === undefined) throw new SubagentRuntimeError(`run not found: ${request.runId}`, 'RUN_NOT_FOUND');
    throw new SubagentRuntimeError(`attempt not found: ${request.runId}/${attemptId}`, 'NOT_FOUND');
  }
  assertVisibleAttempt(target, scope);
  return target;
}

export function assertAttemptController(owners: OwnerStore | undefined, ownerRef: string, controllerToken?: string): void {
  if (owners?.read(ownerRef)?.state === 'active' && !owners.authenticate(ownerRef, controllerToken ?? '')) {
    throw new SubagentRuntimeError('active owner requires a matching controllerToken for mutations', 'FORBIDDEN');
  }
}

export function resolveControlTarget(
  scope: AttemptScope | undefined,
  request: { runId: string; attemptId?: string },
  getCurrent: (runId: string) => AgentRun | undefined,
): AgentRun {
  const current = resolveVisibleAttempt(scope, { runId: request.runId }, getCurrent);
  if (request.attemptId !== undefined && current.attemptId !== request.attemptId) {
    throw new SubagentRuntimeError(`attempt mismatch for ${current.runId}: current ${current.attemptId}`, 'ATTEMPT_MISMATCH');
  }
  return current;
}
