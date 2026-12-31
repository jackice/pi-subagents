import { randomUUID } from 'node:crypto';
import { ROOT_ANCHOR, TASK_NAMESPACE, canonicalJson, deriveApiDelegationId, digestOf, uuidV5 } from '../runtime/identity.ts';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { AgentDefinition } from '../definitions/agents.ts';
import { agentDigest, loadAgentDefinitions, resolveSkillManifest } from '../definitions/agents.ts';
import { isMutatingAgent, SubagentRuntimeError, type AgentRun, type RunMode, type SubagentService } from '../runtime/subagent-service.ts';
import { reattachDetachedRun } from '../runtime/detached-backend.ts';
import type { WorktreeManager } from '../worktree/manager.ts';
import type { AdmissionStore } from '../storage/admission-store.ts';
import type { OperationStore, OperationLookup } from '../storage/operation-store.ts';
import { ControlError, type ControlStore } from '../storage/control-store.ts';
import { OwnerError, type OwnerStore } from '../storage/owner-store.ts';
import { assertAttemptController, assertVisibleAttempt, currentAttemptScope, isVisibleAttempt, listVisibleAttempts, requireAttemptScope, resolveControlTarget, resolveVisibleAttempt } from '../integration/attempt-access.ts';
import { dispatchAttemptControl } from '../integration/attempt-control.ts';
import { WorkspaceError, type ManagedWorkspaces } from '../worktree/managed.ts';
import { ArtifactInputError, type ArtifactInputResolver } from '../runtime/artifact-inputs.ts';
import { READ_ONLY_TOOLS } from '../runtime/read-scope.ts';

import { PROTOCOL_VERSION, ProtocolError, buildHello, parseDelegateRequest, type AgentBinding, type Receipt } from './protocol-v2.ts';

export const API_PREFIX = 'jackice:subagents:v2:';
export const API_VERSION = PROTOCOL_VERSION;
const MAX_BYTES = 128 * 1024;
const MAX_SEEN = 128;
function bindingOf(agent: AgentDefinition, manifest: ReturnType<typeof resolveSkillManifest>): AgentBinding {
  const project = (entry: (typeof manifest)[number]) => ({ id: entry.id, source: entry.source, digest: entry.digest, optional: entry.optional });
  const required = manifest.filter((entry) => !entry.optional).map(project);
  const optional = manifest.filter((entry) => entry.optional).map(project);
  return {
    agentId: agent.id,
    source: agent.sourcePath,
    agentDigest: agentDigest(agent, manifest),
    model: agent.model ?? null,
    thinking: agent.thinking ?? null,
    effectiveToolCapabilities: {
      tools: [...agent.tools],
      write: isMutatingAgent(agent),
    },
    requiredSkillManifest: required,
    allowedOptionalSkillManifest: optional,
    resourceManifestDigest: digestOf({ required: required.map(({ id, source, digest }) => ({ id, source, digest })), optional: optional.map(({ id, source, digest }) => ({ id, source, digest })) }),
    ...(agent.skillDiagnostics === undefined ? {} : { skillDiagnostics: [...agent.skillDiagnostics] }),
  };
}

type SdkRegistrar = { register(runId: string, ctx: ExtensionContext, agentDir: string): void };

export interface FacadeDeps {
  service: SubagentService;
  sdk: SdkRegistrar;
  agentDir(): string;
  getContext(): ExtensionContext | undefined;
  worktrees?: WorktreeManager | undefined;
  workspaces?: ManagedWorkspaces | undefined;
  admissions?: AdmissionStore | undefined;
  operations?: OperationStore | undefined;
  controls?: ControlStore | undefined;
  owners?: OwnerStore | undefined;
  activeWorkspaceClaims?: ((ownerRef: string) => number) | undefined;
  /** Authoritative persisted busy check run inside the owner close critical section. */
  ownerBusyReason?: ((ownerRef: string) => string | undefined) | undefined;
  readAttempt?: ((ref: { runId: string; attemptId: string }) => AgentRun | undefined) | undefined;
  /** H1-04：可信只读附件 resolver；缺省时 Facade inputs 返回 UNAVAILABLE。 */
  resolveInputs?: ArtifactInputResolver | undefined;
}

interface Reply {
  v: 2;
  callId: string;
  epoch: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strictKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new ApiError('INVALID_REQUEST', `${what} has unknown field ${key}`);
}

function assertSize(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_BYTES) throw new ApiError('PAYLOAD_TOO_LARGE', 'message exceeds 128 KiB');
}

function textParam(value: unknown, name: string, max = 32 * 1024): string {
  if (typeof value !== 'string' || value.trim().length === 0 || Buffer.byteLength(value, 'utf8') > max) {
    throw new ApiError('INVALID_REQUEST', `${name} must be a non-empty string up to ${max} bytes`);
  }
  return value;
}

function findAgent(agents: readonly AgentDefinition[], id: unknown): AgentDefinition {
  const name = textParam(id, 'agent', 64);
  const agent = agents.find((candidate) => candidate.id === name);
  if (agent === undefined) throw new ApiError('AGENT_NOT_FOUND', `agent not found: ${name}`);
  return agent;
}

function serialize(run: AgentRun): AgentRun {
  return { ...run, usage: { ...run.usage } };
}

/** 续跑只继承源 attempt 的有效权限并允许收窄，绝不由当前角色重新扩大能力。 */
function narrowToEffectiveSpec(agent: AgentDefinition, previous: Pick<AgentRun, 'tools' | 'access' | 'extensions' | 'extensionPaths'>): AgentDefinition {
  const priorAccess = previous.access ?? (previous.tools.some((tool) => !READ_ONLY_TOOLS.includes(tool)) ? 'write' : 'read');
  const allowed = new Set(previous.tools);
  const tools = agent.tools.filter((tool) => allowed.has(tool) && (priorAccess === 'write' || READ_ONLY_TOOLS.includes(tool)));
  return {
    ...agent,
    tools,
    extensions: previous.extensions === undefined ? [] : [...previous.extensions],
    extensionPaths: previous.extensionPaths === undefined ? [] : [...previous.extensionPaths],
  };
}

export function createSubagentFacadeV2(pi: ExtensionAPI, deps: FacadeDeps): void {
  if (typeof pi.events?.on !== 'function') return;
  let epoch = randomUUID();
  const seen = new Map<string, Reply>();
  const pending = new Map<string, Promise<Reply>>();

  const context = (): ExtensionContext => {
    const ctx = deps.getContext();
    if (ctx === undefined) throw new ApiError('NOT_READY', 'session is not ready');
    return ctx;
  };
  const definitions = (ctx: ExtensionContext): AgentDefinition[] => loadAgentDefinitions({
    agentDir: deps.agentDir(),
    cwd: ctx.cwd,
    projectTrusted: ctx.isProjectTrusted(),
    includeBuiltins: true,
  });
  const ownerOf = (ctx: ExtensionContext): { sessionId?: string; branchId?: string } => {
    if (ctx.sessionManager === undefined) return {};
    return { sessionId: ctx.sessionManager.getSessionId(), branchId: ctx.sessionManager.getLeafId() ?? ROOT_ANCHOR };
  };
  const currentRun = (id: string) => deps.service.get(id);
  const replayMember = (ctx: ExtensionContext, ref: { runId: string; attemptId: string }): AgentRun => {
    const scope = currentAttemptScope(ctx.sessionManager);
    if (scope !== undefined) {
      try {
        return resolveVisibleAttempt(scope, ref, currentRun, deps.readAttempt);
      } catch (error) {
        if (!(error instanceof SubagentRuntimeError) || error.code !== 'NOT_FOUND') throw error;
      }
    }
    return { ...ref, state: 'unknown', availability: 'unknown' } as never;
  };
  /** v2 operation receipt 的持久重放：跨重启返回原 member refs，不重新派发。 */
  const branchAllowed = (ctx: ExtensionContext, owner: { sessionId?: string; branchId?: string }): boolean => {
    if (owner.branchId === undefined) return true;
    return isVisibleAttempt(owner, currentAttemptScope(ctx.sessionManager));
  };
  const ownedBySession = (ctx: ExtensionContext, record: { owner: { sessionId?: string } }): boolean => {
    const sessionId = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
    return record.owner.sessionId === undefined || record.owner.sessionId === sessionId;
  };
  const operationReplay = (ctx: ExtensionContext, requestIdRaw: string, requestDigest: string): { admission: NonNullable<ReturnType<AdmissionStore['read']>>; members: Array<{ runId: string; attemptId: string }> } | undefined => {
    const operations = deps.operations;
    if (operations === undefined) return undefined;
    const sessionId = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
    const lookup = operations.get(sessionId, requestIdRaw);
    if (lookup?.state !== 'committed') return undefined;
    if (lookup.receipt.requestDigest !== requestDigest) throw new ApiError('CONFLICT', 'same request id with a different request');
    const admission = deps.admissions?.read(lookup.receipt.admissionId);
    if (admission === undefined) throw new ApiError('REPLAY_UNAVAILABLE', `operation receipt ${lookup.receipt.admissionId} has no admission`);
    const existingOwner = admission.owner.sessionId;
    if (existingOwner !== undefined && existingOwner !== sessionId) throw new ApiError('FORBIDDEN', 'admission belongs to another session');
    if (admission.owner.branchId !== undefined && !branchAllowed(ctx, admission.owner)) throw new ApiError('FORBIDDEN', 'admission belongs to another branch');
    return { admission, members: lookup.receipt.members.map((member) => ({ runId: member.runId, attemptId: member.attemptId })) };
  };

  const spawn = (ctx: ExtensionContext, params: Record<string, unknown>, requestIdRaw: string, controllerToken?: string): AgentRun => {
    const agent = findAgent(definitions(ctx), params.agent);
    const task = textParam(params.task, 'task', 64 * 1024);
    const mode = (params.mode ?? 'background') as RunMode;
    if (mode !== 'foreground' && mode !== 'background') throw new ApiError('INVALID_REQUEST', 'mode must be foreground or background');
    const outputSchema = params.outputSchema;
    if (outputSchema !== undefined && !record(outputSchema)) throw new ApiError('INVALID_REQUEST', 'outputSchema must be an object');
    const wantsWorktree = params.worktree === true;
    if (wantsWorktree && deps.worktrees === undefined) throw new ApiError('WORKTREE_UNAVAILABLE', 'worktree manager is not configured');
    if (typeof params.worktree !== 'undefined' && typeof params.worktree !== 'boolean') throw new ApiError('INVALID_REQUEST', 'worktree must be a boolean');
    const sessionId = ctx.sessionManager?.getSessionId();
    const ownerGeneration = deps.owners?.read(sessionId ?? 'unknown-session')?.generation;
    const delegationId = deriveApiDelegationId(sessionId ?? 'unknown-session', requestIdRaw);
    const requestDigest = digestOf({ method: 'spawn', agent: agent.id, task, mode, worktree: wantsWorktree, schema: outputSchema ?? null });
    const durable = operationReplay(ctx, requestIdRaw, requestDigest);
    if (durable !== undefined) {
      const member = durable.members[0];
      if (member === undefined) throw new ApiError('CONFLICT', 'operation receipt has no members');
      return replayMember(ctx, member);
    }
    // 先用稳定 requestId 查已提交 admission：跨重启/缓存淘汰的重放不再取新 worktree 或重新派发。
    const existing = deps.admissions?.findByRequest(requestIdRaw).find((record) => ownedBySession(ctx, record));
    if (existing !== undefined) {
      if (existing.requestDigest !== requestDigest) throw new ApiError('CONFLICT', 'same request id with a different spawn request');
      if (!ownedBySession(ctx, existing)) throw new ApiError('FORBIDDEN', 'admission belongs to another session');
      if (existing.owner.branchId !== undefined && !branchAllowed(ctx, existing.owner)) throw new ApiError('FORBIDDEN', 'admission belongs to another branch');
      const member = existing.members[0];
      if (member === undefined) throw new ApiError('REPLAY_UNAVAILABLE', 'admission has no members');
      return replayMember(ctx, { runId: member.runId, attemptId: member.initialAttemptId });
    }
    const runId = randomUUID();
    const lease = wantsWorktree ? deps.worktrees?.acquire({ cwd: ctx.cwd, runId }) : undefined;
    try {
      const admitted = deps.service.admitBatch({
        delegationId,
        requestId: requestIdRaw,
        operationId: requestIdRaw,
        ownerRef: sessionId ?? 'unknown-session',
        ...(controllerToken === undefined ? { ownerless: true } : { controllerToken }),
        requestDigest,
        goal: task.length > 1024 ? `${task.slice(0, 1021)}…` : task,
        mode,
        owner: ownerOf(ctx),
        items: [{
          agent, task, mode, cwd: lease?.worktree ?? ctx.cwd, ...ownerOf(ctx),
          access: isMutatingAgent(agent) ? 'write' : 'read',
          ...(ownerGeneration === undefined ? {} : { ownerGeneration }),
          extensions: agent.extensions ?? [],
          extensionPaths: agent.extensionPaths ?? [],
          agentDigest: agentDigest(agent, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent })),
          revalidateAgent: () => {
            const current = findAgent(definitions(ctx), agent.id);
            return agentDigest(current, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: current }));
          },
          ...(lease === undefined ? {} : { worktreePath: lease.worktree, worktreeLease: lease.leaseId, worktreeRoot: lease.root }),
          ...(outputSchema === undefined ? {} : { outputSchema }),
        }],
      }, (created) => deps.sdk.register(created.runId, ctx, deps.agentDir()));
      return admitted.runs[0] as AgentRun;
    } catch (error) {
      if (lease !== undefined) deps.worktrees?.release(lease.leaseId);
      throw error;
    }
  };

  const dispatch = async (method: string, params: unknown, requestIdRaw: string, controllerToken: string | undefined): Promise<unknown> => {
    const ctx = context();
    const assertMutationOwner = (_value: Record<string, unknown>): void => {
      const ownerRef = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
      assertAttemptController(deps.owners, ownerRef, controllerToken);
    };
    if (method === 'hello') return { epoch, methods: ['hello', 'listAgents', 'spawn', 'spawnMany', 'delegate', 'getByOperation', 'list', 'inspect', 'wait', 'cancel', 'steer', 'reuse', 'resume', 'followUp', 'reattach', 'confirmCleanup', 'owner.open', 'owner.acquire', 'owner.release', 'owner.close', 'workspace.open', 'workspace.inspect', 'workspace.claim', 'workspace.releaseClaim', 'workspace.recoverClaim', 'workspace.close'], ...buildHello() };
    if (method === 'listAgents') {
      if (params !== undefined && !record(params)) throw new ApiError('INVALID_REQUEST', 'listAgents params must be an object');
      const query = params ?? {};
      strictKeys(query, ['id'], 'listAgents params');
      const agents = definitions(ctx);
      const selected = query.id === undefined ? agents : [findAgent(agents, query.id)];
      return selected.map((agent) => bindingOf(agent, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent })));
    }
    if (method === 'list') {
      return listVisibleAttempts(deps.service, currentAttemptScope(ctx.sessionManager)).map(serialize);
    }
    if (!record(params)) throw new ApiError('INVALID_REQUEST', 'params must be an object');
    const receiptOf = (input: {
      operationId: string;
      delegationId: string;
      requestDigest: string;
      members: readonly { runId: string; attemptId: string }[];
    }): Receipt => ({
      operationId: input.operationId,
      delegationId: input.delegationId,
      requestDigest: input.requestDigest,
      members: input.members.map((member, index) => ({ index, ref: { runId: member.runId, attemptId: member.attemptId } })),
    });
    if (method === 'delegate') {
      assertMutationOwner(params);
      let delegateRequest;
      try {
        delegateRequest = parseDelegateRequest(params);
      } catch (error) {
        if (error instanceof ProtocolError) throw new ApiError(error.code, error.message);
        throw error;
      }

      if (delegateRequest.workspace === undefined && delegateRequest.tasks.some((task) => task.access === 'write')) {
        throw new ApiError('INVALID_REQUEST', 'workspace is required for write delegation');
      }
      const operations = deps.operations;
      if (operations === undefined) throw new ApiError('UNAVAILABLE', 'operation receipts are not configured');
      const sessionId = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
      const requestDigest = digestOf({
        method: 'delegate',
        goal: delegateRequest.goal,
        mode: delegateRequest.mode,
        workspace: delegateRequest.workspace ?? null,
        tasks: delegateRequest.tasks.map((task) => ({
          agent: task.agent,
          task: task.task,
          access: task.access,
          name: task.name ?? null,
          schema: task.outputSchema ?? null,
          expectedAgentDigest: task.expectedAgentDigest ?? null,
          ...(task.inputs === undefined ? {} : { inputs: task.inputs }),
        })),
      });
      // 已提交 operation 只按原请求重放，不能因 Skill 资源后来变化而重新解析或拒绝。
      const replay = operationReplay(ctx, delegateRequest.operationId, requestDigest);
      if (replay !== undefined) {
        return { receipt: receiptOf({ operationId: delegateRequest.operationId, delegationId: replay.admission.delegationId, requestDigest, members: replay.members }) };
      }
      const agents = definitions(ctx);
      const resolved = delegateRequest.tasks.map((task) => {
        const agent = findAgent(agents, task.agent);
        const skillManifest = resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent });
        const digest = agentDigest(agent, skillManifest);
        if (task.expectedAgentDigest !== undefined && task.expectedAgentDigest !== digest) {
          throw new ApiError('CONFLICT', `agent digest mismatch for ${task.agent}`);
        }
        if (task.access === 'write' && !isMutatingAgent(agent)) {
          throw new ApiError('INVALID_REQUEST', `agent ${agent.id} has no write capability for access=write`);
        }
        if (task.access === 'read' && (agent.extensionPaths?.length ?? 0) > 0) {
          throw new ApiError('INVALID_REQUEST', `agent ${agent.id} extensions are not allowed for read-only delegation`);
        }
        const effectiveAgent = task.access === 'read'
          ? { ...agent, tools: agent.tools.filter((tool) => READ_ONLY_TOOLS.includes(tool)) }
          : agent;
        if (effectiveAgent.tools.length === 0) throw new ApiError('INVALID_REQUEST', `agent ${agent.id} has no allowed tools for access=${task.access}`);
        const resolvedInputs = task.inputs === undefined ? undefined : (() => {
          if (deps.resolveInputs === undefined) throw new ApiError('UNAVAILABLE', 'read-only artifact inputs are not configured');
          const owner = deps.owners?.read(sessionId);
          try {
            return deps.resolveInputs.resolve(task.inputs, {
              ownerRef: sessionId,
              sessionId,
              ...(context().sessionManager?.getLeafId() === null ? {} : { branchId: context().sessionManager?.getLeafId() as string }),
              ...(owner?.generation === undefined ? {} : { ownerGeneration: owner.generation }),
            });
          } catch (error) {
            if (error instanceof ArtifactInputError) {
              if (error.code === 'ARTIFACT_TAMPERED') throw new ApiError('CONFLICT', error.message);
              if (error.code === 'ARTIFACT_NOT_FOUND') throw new ApiError('NOT_FOUND', error.message);
              throw new ApiError('INVALID_REQUEST', error.message);
            }
            throw error;
          }
        })();
        return { task, agent: effectiveAgent, digest, resolvedInputs };
      });
      const ownerGeneration = deps.owners?.read(sessionId)?.generation;
      const items = resolved.map(({ task, agent, digest, resolvedInputs }) => ({
        agent,
        task: task.task,
        agentDigest: digest,
        revalidateAgent: () => {
          const current = findAgent(definitions(ctx), task.agent);
          return agentDigest(current, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: current }));
        },
        ...(task.name === undefined ? {} : { name: task.name }),
        mode: delegateRequest.mode,
        access: task.access,
        ...(ownerGeneration === undefined ? {} : { ownerGeneration }),
        extensions: task.access === 'read' ? [] : (agent.extensions ?? []),
        extensionPaths: task.access === 'read' ? [] : (agent.extensionPaths ?? []),
        cwd: delegateRequest.workspace === undefined ? ctx.cwd : (() => {
          const inspected = deps.workspaces?.inspect(delegateRequest.workspace, sessionId);
          if (inspected === undefined) throw new ApiError('WORKSPACE_NOT_FOUND', 'delegated workspace was not found');
          return inspected.record.canonicalRoot;
        })(),
        ...ownerOf(ctx),
        ...(task.outputSchema === undefined ? {} : { outputSchema: task.outputSchema }),
        ...(resolvedInputs === undefined ? {} : { inputs: resolvedInputs.inputs }),
        ...(delegateRequest.workspace === undefined ? {} : { workspaceRef: delegateRequest.workspace }),
      }));
      const inputRoots = [...new Set(resolved.flatMap(({ resolvedInputs }) => resolvedInputs?.roots ?? []))];
      const admitted = deps.service.admitBatch({
        delegationId: deriveApiDelegationId(sessionId, delegateRequest.operationId),
        requestId: delegateRequest.operationId,
        operationId: delegateRequest.operationId,
        ownerRef: sessionId,
        ...(controllerToken === undefined ? { ownerless: true } : { controllerToken }),
        requestDigest,
        ...(inputRoots.length === 0 ? {} : { inputRoots }),
        goal: delegateRequest.goal,
        mode: delegateRequest.mode,
        owner: ownerOf(ctx),
        items,
      }, (created) => deps.sdk.register(created.runId, ctx, deps.agentDir()));
      return {
        receipt: receiptOf({
          operationId: delegateRequest.operationId,
          delegationId: admitted.admission.delegationId,
          requestDigest,
          members: admitted.admission.members.map((member) => ({ runId: member.runId, attemptId: member.initialAttemptId })),
        }),
      };
    }
    if (method === 'getByOperation') {
      strictKeys(params, ['operationId', 'ownerRef'], 'getByOperation params');
      const operationId = textParam(params.operationId, 'operationId', 128);
      const actualOwner = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
      if (params.ownerRef !== undefined) {
        const requestedOwner = textParam(params.ownerRef, 'ownerRef', 128);
        if (requestedOwner !== actualOwner) throw new ApiError('FORBIDDEN', 'operation belongs to another owner');
      }
      const operations = deps.operations;
      if (operations === undefined) throw new ApiError('UNAVAILABLE', 'operation receipts are not configured');
      let lookup: OperationLookup | undefined;
      try {
        lookup = operations.get(actualOwner, operationId);
      } catch (error) {
        throw new ApiError('UNKNOWN', error instanceof Error ? error.message : String(error));
      }
      if (lookup?.state === 'committed') {
        const admission = deps.admissions?.read(lookup.receipt.admissionId);
        if (admission === undefined) return { state: 'unknown', reason: 'ADMISSION_MISSING' };
        if (admission.owner.branchId !== undefined) assertVisibleAttempt(admission.owner, currentAttemptScope(ctx.sessionManager));
        return {
          state: 'found',
          receipt: receiptOf({
            operationId,
            delegationId: admission.delegationId,
            requestDigest: lookup.receipt.requestDigest,
            members: lookup.receipt.members,
          }),
        };
      }
      if (lookup?.state === 'prepared') return { state: 'unknown', reason: 'PREPARED' };
      return { state: 'proven_absent' };
    }
    if (method === 'spawn') {
      strictKeys(params, ['agent', 'task', 'mode', 'outputSchema', 'worktree'], 'spawn params');
      assertMutationOwner(params);
      return serialize(spawn(ctx, params, requestIdRaw, controllerToken));
    }
    if (method === 'spawnMany') {
      strictKeys(params, ['tasks', 'mode'], 'spawnMany params');
      assertMutationOwner(params);
      if (!Array.isArray(params.tasks) || params.tasks.length === 0) throw new ApiError('INVALID_REQUEST', 'tasks must be a non-empty array');
      const agents = definitions(ctx);
      const mode = (params.mode ?? 'background') as RunMode;
      if (mode !== 'foreground' && mode !== 'background') throw new ApiError('INVALID_REQUEST', 'mode must be foreground or background');
      const inputs = params.tasks.map((item) => {
        if (!record(item)) throw new ApiError('INVALID_REQUEST', 'task must be an object');
        strictKeys(item, ['agent', 'task'], 'task');
        const selected = findAgent(agents, item.agent);
        return {
          agent: selected,
          task: textParam(item.task, 'task', 64 * 1024),
          mode,
          cwd: ctx.cwd,
          access: isMutatingAgent(selected) ? 'write' as const : 'read' as const,
          extensions: selected.extensions ?? [],
          extensionPaths: selected.extensionPaths ?? [],
          ...(deps.owners?.read(ctx.sessionManager?.getSessionId() ?? 'unknown-session')?.generation === undefined ? {} : { ownerGeneration: deps.owners.read(ctx.sessionManager?.getSessionId() ?? 'unknown-session')?.generation }),
          ...ownerOf(ctx),
          agentDigest: agentDigest(selected, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: selected })),
          revalidateAgent: () => {
            const currentAgent = findAgent(definitions(ctx), selected.id);
            return agentDigest(currentAgent, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: currentAgent }));
          },
        };
      });
      const sessionId = ctx.sessionManager?.getSessionId();
      const delegationId = deriveApiDelegationId(sessionId ?? 'unknown-session', requestIdRaw);
      const requestDigest = digestOf({ method: 'spawnMany', mode, tasks: inputs.map((input) => ({ agent: input.agent.id, task: input.task })) });
      const durable = operationReplay(ctx, requestIdRaw, requestDigest);
      if (durable !== undefined) {
        return durable.members.map((member) => serialize(replayMember(ctx, member)));
      }
      const existing = deps.admissions?.findByRequest(requestIdRaw).find((record) => ownedBySession(ctx, record));
      if (existing !== undefined) {
        if (existing.requestDigest !== requestDigest) throw new ApiError('CONFLICT', 'same request id with a different spawnMany request');
        if (existing.owner.branchId !== undefined && !branchAllowed(ctx, existing.owner)) throw new ApiError('FORBIDDEN', 'admission belongs to another branch');
        return existing.members.map((member) => serialize(replayMember(ctx, { runId: member.runId, attemptId: member.initialAttemptId })));
      }
      const admitted = deps.service.admitBatch({
        delegationId, requestId: requestIdRaw, operationId: requestIdRaw, ownerRef: sessionId ?? 'unknown-session', requestDigest, goal: 'Delegated tasks', mode,
        ...(controllerToken === undefined ? { ownerless: true } : { controllerToken }),
        owner: ownerOf(ctx),
        items: inputs,
      }, (created) => deps.sdk.register(created.runId, ctx, deps.agentDir()));
      return admitted.runs.map(serialize);
    }
    const attemptIdOf = (params: Record<string, unknown>): string | undefined => params.attemptId === undefined ? undefined : textParam(params.attemptId, 'attemptId', 128);
    const exactOwned = (params: Record<string, unknown>, scope = currentAttemptScope(ctx.sessionManager)): AgentRun => {
      const runId = textParam(params.runId, 'runId', 128);
      const attemptId = attemptIdOf(params);
      return resolveControlTarget(scope, { runId, ...(attemptId === undefined ? {} : { attemptId }) }, currentRun);
    };
    if (method === 'inspect') {
      strictKeys(params, ['runId', 'attemptId'], 'inspect params');
      const attemptId = attemptIdOf(params);
      const runId = textParam(params.runId, 'runId', 128);
      return serialize(resolveVisibleAttempt(currentAttemptScope(ctx.sessionManager),
        { runId, ...(attemptId === undefined ? {} : { attemptId }) },
        (id) => deps.service.get(id), deps.readAttempt));
    }
    if (method === 'wait') {
      strictKeys(params, ['runId', 'attemptId'], 'wait params');
      const attemptId = attemptIdOf(params);
      const runId = textParam(params.runId, 'runId', 128);
      const target = resolveControlTarget(currentAttemptScope(ctx.sessionManager), { runId, ...(attemptId === undefined ? {} : { attemptId }) }, (id) => deps.service.get(id));
      const final = attemptId === undefined ? await deps.service.wait(runId) : await deps.service.waitExact({ runId, attemptId });
      assertVisibleAttempt(final, currentAttemptScope(deps.getContext()?.sessionManager));
      if (final.runId !== runId || final.attemptId !== target.attemptId) throw new ApiError('ATTEMPT_MISMATCH', 'wait result belongs to a different attempt');
      return serialize(final);
    }
    if (method === 'reuse') {
      strictKeys(params, ['runId', 'attemptId'], 'reuse params');
      const attemptId = typeof params.attemptId === 'string' && params.attemptId.length > 0 ? params.attemptId : undefined;
      const source = resolveControlTarget(currentAttemptScope(ctx.sessionManager), { runId: textParam(params.runId, 'runId', 128) }, currentRun);
      return serialize(deps.service.reuse(source, ownerOf(ctx), attemptId === undefined ? {} : { attemptId }));
    }
    if (method === 'resume' || method === 'followUp') {
      strictKeys(params, ['runId', 'task', 'mode', 'attemptId'], `${method} params`);
      const sessionId = ctx.sessionManager?.getSessionId();
      const runIdParam = textParam(params.runId, 'runId', 128);
      const task = textParam(params.task, 'task', 64 * 1024);
      const modeParam = params.mode;
      if (modeParam !== undefined && modeParam !== 'foreground' && modeParam !== 'background') throw new ApiError('INVALID_REQUEST', 'mode must be foreground or background');
      const sourceAttempt = attemptIdOf(params);
      const requestId = uuidV5(TASK_NAMESPACE, canonicalJson(['pi-subagents/api-resume/v1', sessionId ?? 'unknown-session', requestIdRaw, method]));
      // 摘要绑定不可变的请求语义（含显式源 attempt）；源 run 当前 attempt 变化不影响重试幂等。
      const requestDigest = digestOf({ method, runId: runIdParam, sourceAttempt: sourceAttempt ?? null, task, mode: modeParam ?? null });
      const durable = operationReplay(ctx, requestId, requestDigest);
      if (durable !== undefined) {
        const member = durable.members[0];
        if (member === undefined) throw new ApiError('CONFLICT', 'operation receipt has no members');
        return serialize(replayMember(ctx, member));
      }
      // 重放先于状态校验：缓存淘汰/重启后源 run 可能已变化，但仍必须返回已提交 attempt。
      const existing = deps.admissions?.findByRequest(requestId).find((record) => ownedBySession(ctx, record));
      if (existing !== undefined) {
        if (existing.requestDigest !== requestDigest) throw new ApiError('CONFLICT', 'same request id with a different resume request');
        const member = existing.members[0];
        assertVisibleAttempt(existing.owner, currentAttemptScope(ctx.sessionManager));
        if (member === undefined) throw new ApiError('REPLAY_UNAVAILABLE', 'resume admission has no members');
        return serialize(replayMember(ctx, { runId: member.runId, attemptId: member.initialAttemptId }));
      }
      const previous = exactOwned({ runId: runIdParam, ...(sourceAttempt === undefined ? {} : { attemptId: sourceAttempt }) });
      const mode = (modeParam ?? previous.mode) as RunMode;
      const key = method === 'followUp' ? 'followUp' : 'resumable';
      const allowed = method === 'followUp' ? ['succeeded'] : ['failed', 'cancelled', 'interrupted'];
      if (method === 'followUp' && previous.reuseKey !== undefined) throw new ApiError('INVALID_STATE', 'reused result handle cannot be followed up');
      if (!allowed.includes(previous.state)) throw new ApiError('INVALID_STATE', `run is not ${key} in state ${previous.state}`);
      if (previous.sessionPath === undefined) throw new ApiError('NO_SESSION', 'run has no resumable session');
      if (previous.cleanup !== 'confirmed') throw new ApiError('RESUME_UNSAFE', 'run cleanup is not confirmed');
      const rawAgent = findAgent(definitions(ctx), previous.agentId);
      const agent = narrowToEffectiveSpec(rawAgent, previous);
      if (agent.tools.length === 0) throw new ApiError('FORBIDDEN', `inherited permissions expose no tools for agent ${rawAgent.id}`);
      const priorAccess = previous.access ?? (previous.tools.some((tool) => !READ_ONLY_TOOLS.includes(tool)) ? 'write' : 'read');
      const effectiveDigest = agentDigest(agent, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent }));
      const ownerGeneration = deps.owners?.read(sessionId ?? 'unknown-session')?.generation;
      const delegationId = deriveApiDelegationId(sessionId ?? 'unknown-session', `${previous.runId}:${previous.attemptId}`);
      const admitted = deps.service.admitBatch({
        delegationId,
        requestId,
        operationId: requestId,
        ownerRef: sessionId ?? 'unknown-session',
        ...(controllerToken === undefined ? { ownerless: true } : { controllerToken }),
        requestDigest,
        goal: `resume ${previous.runId}`.slice(0, 1024),
        mode,
        genericSchema: previous.genericSchema === true,
        owner: ownerOf(ctx),
        items: [{
          agent, task, mode, cwd: previous.cwd, runId: previous.runId, ...ownerOf(ctx),
          access: priorAccess,
          ...(ownerGeneration === undefined ? {} : { ownerGeneration }),
          extensions: agent.extensions ?? [],
          extensionPaths: agent.extensionPaths ?? [],
          agentDigest: effectiveDigest,
          revalidateAgent: () => {
            const currentAgent = narrowToEffectiveSpec(findAgent(definitions(ctx), previous.agentId), previous);
            return agentDigest(currentAgent, resolveSkillManifest({ agentDir: deps.agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: currentAgent }));
          },
          ...(previous.sessionPath === undefined ? {} : { sessionPath: previous.sessionPath }),
          ...(previous.workspaceRef === undefined ? {} : { workspaceRef: previous.workspaceRef }),
          ...(previous.genericSchema === true ? { genericSchema: true } : {}),
          ...(previous.inputPaths === undefined ? {} : { inputPaths: previous.inputPaths }),
          ...(previous.inputDigests === undefined ? {} : { inputDigests: previous.inputDigests }),
          ...(previous.worktreePath === undefined ? {} : { worktreePath: previous.worktreePath }),
          ...(previous.worktreeLease === undefined ? {} : { worktreeLease: previous.worktreeLease }),
          ...(previous.worktreeRoot === undefined ? {} : { worktreeRoot: previous.worktreeRoot }),
          parentRunId: previous.runId, reusedFrom: { runId: previous.runId, attemptId: previous.attemptId },
          ...(previous.outputSchema === undefined ? {} : { outputSchema: previous.outputSchema }),
        }],
      }, (created) => deps.sdk.register(created.runId, ctx, deps.agentDir()));
      return serialize(admitted.runs[0] as AgentRun);
    }
    if (method === 'reattach') {
      strictKeys(params, ['runId', 'attemptId'], 'reattach params');
      const previous = exactOwned(params);
      if (deps.service.hasHandle(previous.runId)) throw new ApiError('ALREADY_ATTACHED', 'run already has a controller handle');
      const attachment = await reattachDetachedRun(previous, deps.agentDir());
      if (attachment.kind !== 'handle') throw new ApiError('REATTACH_FAILED', `reattach returned ${attachment.kind}`);
      let attached = false;
      try {
        const scope = requireAttemptScope(currentAttemptScope(context().sessionManager));
        assertAttemptController(deps.owners, scope.sessionId, controllerToken);
        const target = resolveControlTarget(scope, previous, currentRun);
        attached = deps.service.reattach(target, attachment.handle);
        if (!attached) throw new ApiError('ALREADY_ATTACHED', 'run already has a controller handle');
        return serialize(resolveControlTarget(scope, previous, currentRun));
      } finally {
        if (!attached) attachment.handle.close?.();
      }
    }
    if (method === 'confirmCleanup') {
      strictKeys(params, ['runId', 'attemptId'], 'confirmCleanup params');
      return serialize(deps.service.confirmCleanup(exactOwned(params).runId));
    }
    if (method === 'cancel' || method === 'steer') {
      const isCancel = method === 'cancel';
      strictKeys(params, isCancel ? ['runId', 'attemptId', 'commandId'] : ['runId', 'attemptId', 'message', 'commandId'], `${method} params`);
      const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
      assertAttemptController(deps.owners, scope.sessionId, controllerToken);
      const runId = textParam(params.runId, 'runId', 128);
      const attemptId = attemptIdOf(params);
      const target = resolveControlTarget(scope, { runId, ...(attemptId === undefined ? {} : { attemptId }) }, (id) => deps.service.get(id));
      const ref = { runId: target.runId, attemptId: target.attemptId };
      const commandId = params.commandId === undefined ? undefined : textParam(params.commandId, 'commandId', 128);
      const command = isCancel
        ? { kind: 'cancel' as const }
        : { kind: 'steer' as const, message: textParam(params.message, 'message', 32 * 1024) };
      const result = await dispatchAttemptControl(
        { service: deps.service, controls: deps.controls, ownerRef: scope.sessionId },
        { ref, commandId: commandId ?? uuidV5(TASK_NAMESPACE, canonicalJson(['control', scope.sessionId, requestIdRaw])), ...command },
      );
      if (commandId !== undefined) return { commandId, state: result.state, ref: result.ref };
      if (result.state === 'rejected') throw new ApiError(result.reason ?? 'CONTROL_REJECTED', 'control was rejected');
      if (isCancel) return serialize(result.run ?? target);
      if (result.state === 'unknown') throw new ApiError('UNKNOWN', 'control delivery could not be verified');
      return { accepted: true };
    }
    if (method.startsWith('workspace.')) {
      const workspaces = deps.workspaces;
      if (workspaces === undefined) throw new ApiError('WORKSPACE_UNAVAILABLE', 'managed workspaces are not configured');
      assertMutationOwner(params);
      const ownerRef = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
      const ownerRecord = deps.owners?.read(ownerRef);
      if (ownerRecord !== undefined && ownerRecord.state !== 'active') throw new ApiError('FORBIDDEN', `owner ${ownerRef} is ${ownerRecord.state}, not active`);
      const authorizeWorkspace = (expectedGeneration?: number): void => {
        const owners = deps.owners;
        if (owners === undefined) return;
        // Runs inside the workspace runtime lock so owner release/acquire/close cannot interleave with the mutation.
        const current = owners.read(ownerRef);
        if (current === undefined) return;
        if (current.state !== 'active') throw new ApiError('FORBIDDEN', `owner ${ownerRef} is ${current.state}, not active`);
        if (controllerToken === undefined || !owners.authenticate(ownerRef, controllerToken)) {
          throw new ApiError('FORBIDDEN', 'active owner requires a matching controllerToken for workspace mutations');
        }
        if (expectedGeneration !== undefined && current.generation !== expectedGeneration) {
          throw new ApiError('FORBIDDEN', `owner generation changed from ${expectedGeneration} to ${current.generation}`);
        }
      };
      if (method === 'workspace.open') {
        strictKeys(params, ['operationId', 'baseOid'], 'workspace.open params');
        const operationId = textParam(params.operationId, 'operationId', 128);
        const baseOid = textParam(params.baseOid, 'baseOid', 128);
        const opened = workspaces.open({ operationId, ownerRef, baseOid }, { authorize: () => authorizeWorkspace(ownerRecord?.generation) });
        return { workspaceRef: { workspaceId: opened.record.workspaceId, generation: opened.record.generation }, root: opened.record.canonicalRoot, created: opened.created };
      }
      if (method === 'workspace.inspect') {
        strictKeys(params, ['workspaceId', 'generation'], 'workspace.inspect params');
        const workspaceId = textParam(params.workspaceId, 'workspaceId', 128);
        if (!Number.isInteger(params.generation) || (params.generation as number) < 1) throw new ApiError('INVALID_REQUEST', 'generation must be a positive integer');
        const viewed = workspaces.inspect({ workspaceId, generation: params.generation as number }, ownerRef);
        return {
          workspaceRef: { workspaceId: viewed.record.workspaceId, generation: viewed.record.generation },
          state: viewed.record.state,
          root: viewed.record.canonicalRoot,
          baseOid: viewed.record.baseOid,
          claims: viewed.claims.map((claim) => ({ claimRef: claim.claimRef, access: claim.access, ownerRef: claim.ownerRef, state: claim.state, ...(claim.subjectRef === undefined ? {} : { subjectRef: claim.subjectRef }) })),
        };
      }
      if (method === 'workspace.recoverClaim') {
        strictKeys(params, ['operationId', 'workspaceId', 'generation', 'claimRef', 'cleanupConfirmed'], 'workspace.recoverClaim params');
        const operationId = textParam(params.operationId, 'operationId', 128);
        const workspaceId = textParam(params.workspaceId, 'workspaceId', 128);
        if (!Number.isInteger(params.generation) || (params.generation as number) < 1) throw new ApiError('INVALID_REQUEST', 'generation must be a positive integer');
        const claimRef = textParam(params.claimRef, 'claimRef', 128);
        if (typeof params.cleanupConfirmed !== 'boolean') throw new ApiError('INVALID_REQUEST', 'cleanupConfirmed must be boolean');
        if (!params.cleanupConfirmed) throw new ApiError('RECOVERY_UNPROVEN', 'cleanup must be confirmed');
        const ref = { workspaceId, generation: params.generation as number };
        const inspected = workspaces.inspect(ref, ownerRef);
        const target = inspected.claims.find((claim) => claim.claimRef === claimRef && claim.state === 'active');
        if (target === undefined) return { recovered: false, claimRef, state: undefined };
        if (target.ownerRef !== ownerRef) throw new ApiError('FORBIDDEN', 'claim belongs to another owner');
        // 服务端自行验证绑定 attempt 的终态与清理证据，不信任调用方布尔值。
        const subject = target.subjectRef;
        const slash = subject === undefined ? -1 : subject.indexOf('/');
        const evidenceRunId = subject === undefined || slash <= 0 ? '' : subject.slice(0, slash);
        const evidenceAttemptId = subject === undefined || slash <= 0 ? '' : subject.slice(slash + 1);
        const bound = evidenceRunId.length === 0 || evidenceAttemptId.length === 0 || evidenceAttemptId.includes('/') ? undefined : deps.service.get(evidenceRunId);
        const terminal = bound !== undefined && bound.attemptId === evidenceAttemptId && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(bound.state);
        if (bound === undefined || !terminal || bound.cleanup !== 'confirmed') {
          throw new ApiError('RECOVERY_UNPROVEN', 'claim recovery requires a terminal attempt with confirmed cleanup');
        }
        const recovered = workspaces.recoverClaim({
          operationId, ref, claimRef, ownerRef,
          evidence: { runId: evidenceRunId, attemptId: evidenceAttemptId, terminal: true, cleanup: 'confirmed' },
        }, { authorize: () => authorizeWorkspace(ownerRecord?.generation) });
        return { recovered: recovered !== undefined, claimRef, state: recovered?.state };
      }
      if (method === 'workspace.claim' || method === 'workspace.releaseClaim') {
        if (method === 'workspace.claim') {
          strictKeys(params, ['operationId', 'workspaceId', 'generation', 'access', 'subjectRef'], 'workspace.claim params');
          const operationId = textParam(params.operationId, 'operationId', 128);
          const workspaceId = textParam(params.workspaceId, 'workspaceId', 128);
          if (!Number.isInteger(params.generation) || (params.generation as number) < 1) throw new ApiError('INVALID_REQUEST', 'generation must be a positive integer');
          if (params.access !== 'read' && params.access !== 'write') throw new ApiError('INVALID_REQUEST', 'access must be read or write');
          const claimed = workspaces.acquireAccess({
            operationId, ref: { workspaceId, generation: params.generation as number }, access: params.access, ownerRef,
            controllerGeneration: ownerRecord?.generation ?? 1,
            ...(typeof params.subjectRef === 'string' ? { subjectRef: textParam(params.subjectRef, 'subjectRef', 128) } : {}),
          }, { authorize: () => authorizeWorkspace(ownerRecord?.generation) });
          const workspaceRecord = workspaces.inspect({ workspaceId, generation: params.generation as number }, ownerRef).record;
          const receipt = {
            version: 1,
            ref: `claim-receipt:${claimed.claim.claimRef}`,
            claimRef: claimed.claim.claimRef,
            workspaceRef: { workspaceId: claimed.claim.workspaceId, generation: claimed.claim.workspaceGeneration },
            canonicalRoot: workspaceRecord.canonicalRoot,
            access: claimed.claim.access,
            ownerRef: claimed.claim.ownerRef,
            controllerGeneration: claimed.claim.controllerGeneration,
            acquireOperationId: claimed.claim.operationId,
            ...(claimed.claim.subjectRef === undefined ? {} : { subjectRef: claimed.claim.subjectRef }),
            acquiredAt: claimed.claim.acquiredAt,
          };
          return { claim: { claimRef: claimed.claim.claimRef, access: claimed.claim.access, state: claimed.claim.state }, token: claimed.token, receipt: { ...receipt, digest: digestOf(receipt) } };
        }
        strictKeys(params, ['operationId', 'workspaceId', 'generation', 'claimToken'], 'workspace.releaseClaim params');
        const operationId = textParam(params.operationId, 'operationId', 128);
        const workspaceId = textParam(params.workspaceId, 'workspaceId', 128);
        if (!Number.isInteger(params.generation) || (params.generation as number) < 1) throw new ApiError('INVALID_REQUEST', 'generation must be a positive integer');
        const claimToken = textParam(params.claimToken, 'claimToken', 256);
        const released = workspaces.releaseAccess({ operationId, ref: { workspaceId, generation: params.generation as number }, claimToken, ownerRef }, { authorize: () => authorizeWorkspace(ownerRecord?.generation) });
        return { claimRef: released.claimRef, state: released.state };
      }
      strictKeys(params, ['operationId', 'workspaceId', 'generation', 'disposition'], 'workspace.close params');
      const operationId = textParam(params.operationId, 'operationId', 128);
      const workspaceId = textParam(params.workspaceId, 'workspaceId', 128);
      if (!Number.isInteger(params.generation) || (params.generation as number) < 1) throw new ApiError('INVALID_REQUEST', 'generation must be a positive integer');
      if (params.disposition !== undefined && params.disposition !== 'retain' && params.disposition !== 'remove_clean') {
        throw new ApiError('INVALID_REQUEST', 'disposition must be retain or remove_clean');
      }
      const disposition = params.disposition === 'remove_clean' ? 'remove_clean' : 'retain';
      const record = workspaces.close({ operationId, ref: { workspaceId, generation: params.generation as number }, disposition, ownerRef }, { authorize: () => authorizeWorkspace(ownerRecord?.generation) });
      return { workspaceId: record.workspaceId, generation: record.generation, state: record.state };
    }
    if (method.startsWith('owner.')) {
      const owners = deps.owners;
      if (owners === undefined) throw new ApiError('OWNER_UNAVAILABLE', 'owner fence is not configured');
      const ownerRef = ctx.sessionManager?.getSessionId() ?? 'unknown-session';
      if (method === 'owner.open' || method === 'owner.acquire') {
        strictKeys(params, ['operationId', 'nonce'], `${method} params`);
        const operationId = textParam(params.operationId, 'operationId', 128);
        const nonce = textParam(params.nonce, 'nonce', 128);
        const receipt = method === 'owner.open' ? owners.open({ ownerRef, operationId, nonce }) : owners.acquire({ ownerRef, operationId, nonce });
        return { ownerRef, generation: receipt.record.generation, state: receipt.record.state, created: receipt.created, ...(receipt.token === undefined ? {} : { token: receipt.token }) };
      }
      strictKeys(params, ['token'], `${method} params`);
      const token = textParam(params.token, 'token', 256);
      if (method === 'owner.release') return { released: owners.release({ ownerRef, token }) };
      const guard = (): string | undefined => {
        const persisted = deps.ownerBusyReason?.(ownerRef);
        if (persisted !== undefined) return persisted;
        const activeRunCount = deps.service.list().filter((run) => run.sessionId === ownerRef && ['queued', 'starting', 'running', 'cancelling'].includes(run.state)).length;
        if (activeRunCount > 0) return `owner ${ownerRef} still has ${activeRunCount} active run(s)`;
        if ((deps.activeWorkspaceClaims?.(ownerRef) ?? 0) > 0) return `owner ${ownerRef} still has active workspace claims`;
        return undefined;
      };
      try {
        return owners.close({ ownerRef, token, guard });
      } catch (error) {
        if (error instanceof OwnerError && error.code === 'OWNER_BUSY') throw new ApiError('OWNER_BUSY', error.message);
        throw error;
      }
    }
    throw new ApiError('UNKNOWN_METHOD', `unknown method: ${method}`);
  };

  const reply = (value: Reply): void => {
    pi.events.emit(`${API_PREFIX}reply:${value.callId}`, value);
  };

  pi.events.on(`${API_PREFIX}request`, (raw: unknown) => {
    void (async () => {
      let id = '';
      let requestEpoch = '';
      try {
        if (record(raw) && typeof raw.callId === 'string') id = raw.callId;
        assertSize(raw);
        if (!record(raw)) throw new ApiError('INVALID_REQUEST', 'request must be an object');
        strictKeys(raw, ['v', 'callId', 'method', 'params', 'epoch', 'ownerRef', 'controllerToken'], 'request');
        if (raw.v !== API_VERSION) throw new ApiError('UNSUPPORTED_VERSION', 'request version must be 2');
        id = textParam(raw.callId, 'callId', 128);
        requestEpoch = typeof raw.epoch === 'string' ? raw.epoch : '';
        const envelopeOwner = raw.ownerRef;
        if (envelopeOwner !== undefined && envelopeOwner !== (context().sessionManager?.getSessionId() ?? 'unknown-session')) throw new ApiError('FORBIDDEN', 'envelope ownerRef does not match the session');
        if (raw.controllerToken !== undefined && typeof raw.controllerToken !== 'string') throw new ApiError('INVALID_REQUEST', 'controllerToken must be a string');
        const method = textParam(raw.method, 'method', 64);
        const mutating = ['spawn', 'spawnMany', 'delegate', 'cancel', 'steer', 'reuse', 'resume', 'followUp', 'reattach', 'confirmCleanup', 'owner.open', 'owner.acquire', 'owner.release', 'owner.close'].includes(method) || method.startsWith('workspace.');
        if (mutating) {
          if (typeof raw.epoch !== 'string' || raw.epoch !== epoch) throw new ApiError('STALE_EPOCH', 'request epoch is stale');
        } else if (raw.epoch !== undefined && raw.epoch !== epoch) {
          throw new ApiError('STALE_EPOCH', 'request epoch is stale');
        }
        const controllerToken = typeof raw.controllerToken === 'string' ? raw.controllerToken : undefined;
        const requestOwner = ownerOf(context());
        if (['reuse', 'resume', 'followUp', 'reattach', 'confirmCleanup'].includes(method)) {
          const scope = requireAttemptScope(currentAttemptScope(context().sessionManager));
          assertAttemptController(deps.owners, scope.sessionId, controllerToken);
        }
        // 授权必须先于任何回复缓存命中；缓存键还必须覆盖请求参数与控制器令牌。
        if (['delegate', 'spawn', 'spawnMany', 'cancel', 'steer'].includes(method) || method.startsWith('workspace.')) {
          assertAttemptController(deps.owners, requestOwner.sessionId ?? 'unknown-session', controllerToken);
        }
        // Owner/workspace operations must consult their durable state on replay; other duplicate envelopes keep request-level replay.
        const cacheable = !method.startsWith('owner.') && !method.startsWith('workspace.')
          && !['inspect', 'list', 'wait', 'cancel', 'steer', 'confirmCleanup'].includes(method);
        const paramsDigest = digestOf((raw.params ?? {}) as Record<string, unknown>);
        const cacheKey = JSON.stringify([epoch, requestOwner.sessionId, requestOwner.branchId, method, id, paramsDigest, controllerToken ?? null]);
        if (cacheable) {
          const cached = seen.get(cacheKey);
          if (cached !== undefined) { reply(cached); return; }
          const inFlight = pending.get(cacheKey);
          if (inFlight !== undefined) { reply(await inFlight); return; }
        }
        const work = (async (): Promise<Reply> => {
          try {
            const result = await dispatch(method, raw.params ?? {}, id, controllerToken);
            return { v: API_VERSION, callId: id, epoch: requestEpoch || epoch, ok: true, result };
          } catch (error) {
            const code = error instanceof ApiError
              ? error.code
              : error instanceof SubagentRuntimeError
                ? error.code
                : error instanceof OwnerError || error instanceof ControlError || error instanceof WorkspaceError
                  ? error.code
                  : 'INTERNAL_ERROR';
            return { v: API_VERSION, callId: id, epoch: requestEpoch || epoch, ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } };
          }
        })();
        if (cacheable) pending.set(cacheKey, work);
        const out = await work;
        if (cacheable && pending.get(cacheKey) === work) {
          pending.delete(cacheKey);
          // 错误与超时按可重试语义处理：只缓存成功回执。
          if (out.ok) {
            seen.set(cacheKey, out);
            if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value as string);
          }
        }
        reply(out);
      } catch (error) {
        const code = error instanceof ApiError || error instanceof SubagentRuntimeError || error instanceof OwnerError
          ? error.code : 'INTERNAL_ERROR';
        const out: Reply = { v: API_VERSION, callId: id, epoch: requestEpoch || epoch, ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } };
        reply(out);
      }
    })();
  });

  pi.on('session_start', () => {
    epoch = randomUUID();
    seen.clear();
    pending.clear();
  });
}

