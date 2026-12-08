import { homedir } from 'node:os';
import path from 'node:path';
import { defineTool, type ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { findAgentDefinition, loadAgentDefinitions, type AgentDefinition } from '../definitions/agents.ts';
import type { AgentRun, SubagentService } from '../runtime/subagent-service.ts';
import type { SdkRunBackend } from '../runtime/sdk-backend.ts';
import { resolveModelForDetached, resolveThinkingForDetached } from '../runtime/sdk-backend.ts';
import type { AdmissionStore, AdmissionRecord } from '../storage/admission-store.ts';
import { resolveTaskOrigin } from './delegation.ts';
import { deriveControlId, deriveDelegationId, deriveRequestId, digestOf, type TaskOrigin } from '../runtime/identity.ts';
import { schema, validateTaskParams, TaskValidationError, type Params, type TaskItem } from './tool-schema.ts';
import { createTaskCardRenderers } from '../ui/tool-card.ts';
import { SddStore, SddError } from './sdd.ts';
import { NO_SCHEMA_SHA256, sddRoot, schemaForRoleOptional } from './sdd-command.ts';
import type { ControlStore } from '../storage/control-store.ts';

export interface SubagentToolDeps {
  service: SubagentService;
  sdk: ReturnType<typeof import('../runtime/sdk-backend.ts').createSdkRunBackend>;
  admissions?: AdmissionStore;
  controls?: ControlStore;
}

interface TaskReceiptItem {
  index: number;
  name?: string;
  agentId: string;
  ref: { runId: string; attemptId: string };
  outcome: { kind: 'admitted' } | { kind: 'terminal'; result: AgentRun } | { kind: 'unavailable'; reason: string } | { kind: 'wait_cancelled' };
}

interface TaskReceipt {
  version: 1;
  delegationId: string;
  goal: string;
  mode: string;
  items: TaskReceiptItem[];
}

function text(value: string, details: unknown = null, isError = false) {
  return { content: [{ type: 'text' as const, text: value }], details, isError };
}

function errorText(message: string) {
  return text(message, null, true);
}

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
}

function loadDefinitions(ctx: { cwd: string; isProjectTrusted(): boolean }): AgentDefinition[] {
  return loadAgentDefinitions({
    agentDir: agentDir(),
    cwd: ctx.cwd,
    projectTrusted: ctx.isProjectTrusted(),
    includeBuiltins: true,
  });
}

function ownerOf(ctx: { sessionManager?: { getSessionId(): string; getLeafId(): string | null } }): { sessionId?: string; branchId?: string } {
  if (ctx.sessionManager === undefined) return {};
  const branchId = ctx.sessionManager.getLeafId();
  return { sessionId: ctx.sessionManager.getSessionId(), ...(branchId === null ? {} : { branchId }) };
}

function originOf(ctx: { sessionManager?: ExtensionToolContext['sessionManager'] }, toolCallId: string): { origin: TaskOrigin } | { reason: string } {
  if (ctx.sessionManager === undefined) return { reason: 'MISSING_SESSION_MANAGER' };
  const resolved = resolveTaskOrigin(ctx.sessionManager, toolCallId, 'task');
  return resolved.ok ? { origin: resolved.origin } : { reason: resolved.reason };
}

function isMutating(agent: AgentDefinition): boolean {
  return agent.tools.includes('edit') || agent.tools.includes('write') || agent.tools.includes('bash');
}

function needsWorktree(items: ReadonlyArray<{ agent: AgentDefinition }>, mode: string): string | undefined {
  const mutating = items.filter((item) => isMutating(item.agent));
  if (mutating.length === 0) return undefined;
  if (mode === 'background') return 'background mutating tasks require an authorized independent worktree (trusted SDD path)';
  if (items.length > 1) return 'mutating tasks cannot run in a read-only batch; run a single foreground task';
  return undefined;
}

function receiptText(receipt: TaskReceipt): string {
  return JSON.stringify(receipt, null, 2);
}

function refOf(run: AgentRun): { runId: string; attemptId: string } {
  return { runId: run.runId, attemptId: run.attemptId };
}

type WaitOutcome = { kind: 'terminal'; result: AgentRun } | { kind: 'unavailable'; reason: string } | { kind: 'wait_cancelled' };

async function waitFor(service: SubagentService, ref: { runId: string; attemptId: string }, signal?: AbortSignal): Promise<WaitOutcome> {
  const current = service.get(ref.runId);
  if (current !== undefined && current.attemptId !== ref.attemptId) return { kind: 'unavailable', reason: 'ATTEMPT_MISMATCH' };
  if (signal?.aborted === true) return { kind: 'wait_cancelled' };
  const outcome = await new Promise<WaitOutcome>((resolve, reject) => {
    const onAbort = () => resolve({ kind: 'wait_cancelled' });
    signal?.addEventListener('abort', onAbort, { once: true });
    service.wait(ref.runId).then((value) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ kind: 'terminal', result: value });
    }, (error: unknown) => {
      signal?.removeEventListener('abort', onAbort);
      // 断线/重建成员是观察不可用，不是执行失败；返回 DTO 而不是普通 error。
      if ((error as { code?: string } | undefined)?.code === 'RUN_UNAVAILABLE') resolve({ kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) });
      else reject(error);
    });
  });
  if (outcome.kind !== 'terminal') return outcome;
  if (outcome.result.attemptId !== ref.attemptId) return { kind: 'unavailable', reason: 'ATTEMPT_MISMATCH' };
  return outcome;
}

/** 控制/查询入口统一校验 owner 与精确 attempt（审查 #1）。 */
function requireAttemptMatch(service: SubagentService, sessionId: string | undefined, ref: { runId: string; attemptId: string }, branches?: readonly string[]): { run: AgentRun } | { error: string } {
  try {
    service.assertOwner(ref.runId, sessionId, branches);
  } catch (error) {
    return { error: `FORBIDDEN: ${error instanceof Error ? error.message : String(error)}` };
  }
  const run = service.get(ref.runId);
  if (run === undefined) return { error: `run not found: ${ref.runId}` };
  if (run.attemptId !== ref.attemptId) return { error: `attempt mismatch for ${ref.runId}: current ${run.attemptId}` };
  return { run };
}

export function createTaskTool(deps: SubagentToolDeps) {
  return defineTool({
    name: 'task',
    label: 'Task',
    description: 'Delegate one task or a bounded batch (1..4) to configured agents, and inspect or control exact attempts.',
    parameters: schema,
    promptSnippet: 'task: delegate work to a configured agent',
    executionMode: 'sequential',
    ...createTaskCardRenderers(),
    execute: async (toolCallId, raw: Params, signal, onUpdate, ctx) => {
      let validated;
      try {
        validated = validateTaskParams(raw);
      } catch (error) {
        if (error instanceof TaskValidationError) return errorText(`${error.code}: ${error.message}`);
        throw error;
      }
      try {
        if (validated.kind === 'list') {
          const agents = loadDefinitions(ctx).map((agent) => ({ id: agent.id, description: agent.description, tools: agent.tools, mutating: isMutating(agent) })).slice(0, 32);
          return text(JSON.stringify({ agents }, null, 2), { agents });
        }
        if (validated.kind === 'status') {
          if (validated.ref !== undefined) {
            const matched = requireAttemptMatch(deps.service, ctx.sessionManager?.getSessionId(), validated.ref, branchIds(ctx));
            if ('error' in matched) return errorText(matched.error);
            return text(formatRun(matched.run), matched.run);
          }
          const runs = deps.service.listFor(ctx.sessionManager?.getSessionId(), branchIds(ctx));
          return text(JSON.stringify(runs.map((run) => summarize(run)), null, 2), { runs });
        }
        if (validated.kind === 'wait') {
          const matched = requireAttemptMatch(deps.service, ctx.sessionManager?.getSessionId(), validated.ref, branchIds(ctx));
          if ('error' in matched) return errorText(matched.error);
          const outcome = await waitFor(deps.service, validated.ref, signal);
          if (outcome.kind === 'wait_cancelled') return errorText('WAIT_CANCELLED: observation aborted; execution state unchanged');
          if (outcome.kind !== 'terminal') return errorText(`UNAVAILABLE: ${outcome.reason}`);
          return terminalText(outcome.result);
        }
        if (validated.kind === 'cancel' || validated.kind === 'steer') {
          const matched = requireAttemptMatch(deps.service, ctx.sessionManager?.getSessionId(), validated.ref, branchIds(ctx));
          if ('error' in matched) return errorText(matched.error);
          const origin = originOf(ctx, toolCallId);
          const commandId = originCtx(origin) === undefined
            ? `legacy-${validated.kind}-${validated.ref.runId}-${validated.ref.attemptId}`
            : deriveControlId(originCtx(origin) as TaskOrigin, validated.kind, validated.ref);
          const ownerRef = originCtx(origin)?.ownerSessionId ?? 'legacy';
          const controls = deps.controls;
          const replay = controls?.get(ownerRef, commandId);
          if (replay !== undefined) {
            return text(JSON.stringify({ version: 1, commandId, ref: replay.target, action: validated.kind, state: replay.state, ...(replay.reason === undefined ? {} : { reason: replay.reason }) }, null, 2), replay, replay.state === 'rejected');
          }
          if (controls !== undefined) {
            controls.begin({ ownerRef, commandId, kind: validated.kind, target: validated.ref, payloadDigest: digestOf({ kind: validated.kind, ref: validated.ref, message: validated.kind === 'steer' ? validated.message : null }) });
          }
          try {
            if (validated.kind === 'steer') {
              await deps.service.steer(validated.ref.runId, validated.message);
              controls?.settle({ ownerRef, commandId, state: 'delivered' });
              return text(JSON.stringify({ version: 1, commandId, ref: validated.ref, action: 'steer', state: 'delivered' }, null, 2));
            }
            const run = await deps.service.cancel(validated.ref.runId);
            const state = run.state === 'succeeded' || run.state === 'failed' ? 'rejected' : 'delivered';
            if (state === 'rejected') controls?.settle({ ownerRef, commandId, state: 'rejected', reason: 'ALREADY_TERMINAL' });
            else controls?.settle({ ownerRef, commandId, state: 'delivered' });
            return text(JSON.stringify({ version: 1, commandId, ref: validated.ref, action: 'cancel', state, ...(state === 'rejected' ? { reason: 'ALREADY_TERMINAL' } : {}) }, null, 2), run, state === 'rejected');
          } catch (error) {
            try { controls?.settle({ ownerRef, commandId, state: 'unknown', reason: error instanceof Error ? error.message : String(error) }); } catch { /* keep original failure */ }
            throw error;
          }
        }
        if (validated.kind === 'resume' || validated.kind === 'follow_up') {
          const resolvedOrigin = originOf(ctx, toolCallId);
          if (!('origin' in resolvedOrigin)) return errorText(`IDENTITY_UNAVAILABLE: ${resolvedOrigin.reason}`);
          const origin = resolvedOrigin.origin;
          // 重放先于 attempt 匹配：resume 成功后 run 的当前 attempt 已经变化。
          const replayRequestId = deriveRequestId(origin, validated.kind, -1);
          const replayExisting = deps.admissions?.findByRequest(replayRequestId)[0];
          if (replayExisting !== undefined) {
            const member = replayExisting.members[0];
            const live = member === undefined ? undefined : deps.service.get(member.runId);
            if (member === undefined || live === undefined || live.attemptId !== member.initialAttemptId) {
              return errorText(`REPLAY_UNAVAILABLE: committed resume attempt ${member?.initialAttemptId ?? '?'} is not loaded; use status with the exact ref`);
            }
            if (replayExisting.mode === 'foreground' && (live.state === 'queued' || live.state === 'starting' || live.state === 'running')) {
              const outcome = await waitFor(deps.service, refOf(live), signal);
              return outcome.kind === 'terminal' ? terminalText(outcome.result) : errorText('UNAVAILABLE: replay attempt did not reach a terminal state');
            }
            return text(formatRun(live), live);
          }
          const matched = requireAttemptMatch(deps.service, ctx.sessionManager?.getSessionId(), validated.ref, branchIds(ctx));
          if ('error' in matched) return errorText(matched.error);
          const previous = matched.run;
          if (previous.cleanup !== 'confirmed') return errorText('RESUME_UNSAFE: cleanup is not confirmed for the source attempt');
          const allowed = validated.kind === 'follow_up' ? ['succeeded'] : ['failed', 'cancelled', 'interrupted'];
          if (!allowed.includes(previous.state)) return errorText(`run is not ${validated.kind === 'follow_up' ? 'follow-up-able' : 'resumable'} in state ${previous.state}`);
          const agent = findAgentDefinition(loadDefinitions(ctx), previous.agentId);
          if (agent === undefined) return errorText(`agent not found: ${previous.agentId}`);
          const mode = validated.mode ?? previous.mode;
          const requestId = deriveRequestId(origin, validated.kind, -1);
          const delegationId = deriveDelegationId(origin, validated.kind);
          const requestDigest = digestOf({
            action: validated.kind, runId: previous.runId, sourceAttempt: previous.attemptId, task: validated.task, mode,
            worktree: previous.worktreePath ?? null, sessionPath: previous.sessionPath ?? null,
          });
          const admitted = deps.service.admitBatch({
            delegationId, requestId, requestDigest,
            goal: `${validated.kind} ${previous.runId}`.slice(0, 1024),
            mode,
            owner: {
              ...(origin.ownerSessionId === undefined ? {} : { sessionId: origin.ownerSessionId }),
              ...(origin.originBranchId === undefined ? {} : { branchId: origin.originBranchId }),
              parentEntryId: origin.parentAssistantEntryId,
              toolCallId,
            },
            items: [{
              agent,
              task: validated.task,
              mode,
              cwd: previous.cwd,
              runId: previous.runId,
              ...(previous.sessionId === undefined ? {} : { sessionId: previous.sessionId }),
              ...(previous.branchId === undefined ? {} : { branchId: previous.branchId }),
              ...(previous.sessionPath === undefined ? {} : { sessionPath: previous.sessionPath }),
              ...(previous.worktreePath === undefined ? {} : { worktreePath: previous.worktreePath }),
              ...(previous.worktreeLease === undefined ? {} : { worktreeLease: previous.worktreeLease }),
              ...(previous.worktreeRoot === undefined ? {} : { worktreeRoot: previous.worktreeRoot }),
              parentRunId: previous.runId,
              reusedFrom: { runId: previous.runId, attemptId: previous.attemptId },
            }],
          }, (run) => deps.sdk.register(run.runId, ctx, agentDir()));
          const created = admitted.runs[0] as AgentRun;
          onUpdate?.(text(`task ${validated.kind} ${created.runId} ${created.state}`, created));
          if (mode === 'foreground') {
            const outcome = await waitFor(deps.service, refOf(created), signal);
            return outcome.kind === 'terminal' ? terminalText(outcome.result) : errorText(outcome.kind === 'unavailable' ? `UNAVAILABLE: ${outcome.reason}` : 'WAIT_CANCELLED: observation aborted');
          }
          return text(formatRun(created), created);
        }
        return await runBatch(deps, validated, toolCallId, ctx, signal, onUpdate);
      } catch (error) {
        return errorText(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

function branchIds(ctx: { sessionManager?: { getLeafId(): string | null; getBranch(): Array<{ id: string }> } }): string[] | undefined {
  if (ctx.sessionManager === undefined) return undefined;
  const ids = ctx.sessionManager.getBranch().map((entry) => entry.id);
  const leaf = ctx.sessionManager.getLeafId();
  return leaf === null || ids.includes(leaf) ? ids : [...ids, leaf];
}

function originCtx(resolved: { origin: TaskOrigin } | { reason: string }): TaskOrigin | undefined {
  return 'origin' in resolved ? resolved.origin : undefined;
}

function summarize(run: AgentRun): Record<string, unknown> {
  return { runId: run.runId, attemptId: run.attemptId, agent: run.agentId, mode: run.mode, state: run.state, cleanup: run.cleanup };
}

function formatRun(run: AgentRun): string {
  return JSON.stringify({
    runId: run.runId,
    attemptId: run.attemptId,
    agent: run.agentId,
    mode: run.mode,
    state: run.state,
    output: run.output,
    structured: run.structured,
    error: run.error,
    sessionPath: run.sessionPath,
    usage: run.usage,
    cleanup: run.cleanup,
  }, null, 2);
}

function terminalText(run: AgentRun): ReturnType<typeof text> {
  return text(formatRun(run), run, run.state !== 'succeeded');
}

async function runBatch(
  deps: SubagentToolDeps,
  validated: Extract<ReturnType<typeof validateTaskParams>, { kind: 'run' }>,
  toolCallId: string,
  ctx: ExtensionToolContext,
  signal: AbortSignal | undefined,
  onUpdate: ((result: ReturnType<typeof text>) => void) | undefined,
) {
  const resolved = originOf(ctx, toolCallId);
  if (!('origin' in resolved)) return errorText(`IDENTITY_UNAVAILABLE: ${resolved.reason}; mutating task dispatch requires a persisted assistant tool call`);
  const origin = resolved.origin;
  const definitions = loadDefinitions(ctx);
  const resolvedItems: Array<{ item: TaskItem; agent: AgentDefinition }> = [];
  for (const item of validated.items) {
    const agent = findAgentDefinition(definitions, item.agent);
    if (agent === undefined) return errorText(`agent not found: ${item.agent}`);
    resolvedItems.push({ item, agent });
  }
  // 普通模型调用没有任意 worktree 入口；SDD delivery 在下面解析并由 service 校验其绑定工作树。
  if (validated.deliveryId === undefined) {
    const worktreeError = needsWorktree(resolvedItems.map((entry) => ({ agent: entry.agent })), validated.mode);
    if (worktreeError !== undefined) return errorText(`WORKTREE_REQUIRED: ${worktreeError}`);
  }
  if (validated.deliveryId !== undefined && deps.admissions === undefined) return errorText('SDD_BINDING_UNAVAILABLE: no admission store configured');
  const delivery = validated.deliveryId === undefined
    ? undefined
    : resolveDelivery(ctx.cwd, validated.deliveryId, origin.ownerSessionId, resolvedItems, validated.items);
  if (delivery !== undefined && 'error' in delivery) return errorText(delivery.error);
  const delegationId = deriveDelegationId(origin, 'run');
  const requestId = deriveRequestId(origin, 'run', -1);
  const requestDigest = digestOf({ action: 'run', goal: validated.goal, mode: validated.mode, items: validated.items.map((item) => ({ agent: item.agent, task: item.task, name: item.name ?? null, nodeId: item.nodeId ?? null })), deliveryId: validated.deliveryId ?? null });
  // 先占用节点（write-once），再提交 admission 与 pump；失败释放本次占用（#9）。
  const claimedNodes: string[] = [];
  if (delivery !== undefined) {
    for (const entry of resolvedItems) {
      const nodeId = entry.item.nodeId as string;
      try {
        delivery.store.claimNode(nodeId, toolCallId);
        claimedNodes.push(nodeId);
      } catch (error) {
        for (const claimed of claimedNodes) delivery.store.releaseClaim(claimed, toolCallId);
        return errorText(error instanceof SddError ? `${error.code}: ${error.message}` : String(error));
      }
    }
  }
  // 在 admission try 之外解析 effective model/thinking，避免模型配置错误被误报为 PERSISTENCE_FAILED。
  const execution = resolvedItems.map((entry) => ({
    thinking: resolveThinkingForDetached(entry.agent, ctx),
    model: ctx.model === undefined ? undefined : resolveModelForDetached(ctx, entry.agent),
  }));
  let admitted: { admission: AdmissionRecord; runs: AgentRun[]; created: boolean };
  try {
    admitted = deps.service.admitBatch({
      delegationId,
      goal: validated.goal,
      mode: validated.mode,
      requestId,
      operationId: requestId,
      ...(origin.ownerSessionId === undefined ? {} : { ownerRef: origin.ownerSessionId }),
      requestDigest,
      ...(validated.deliveryId === undefined ? {} : { admissionId: `${delegationId}-${validated.deliveryId}` }),
      owner: {
        ...(origin.ownerSessionId === undefined ? {} : { sessionId: origin.ownerSessionId }),
        ...(origin.originBranchId === undefined ? {} : { branchId: origin.originBranchId }),
        parentEntryId: origin.parentAssistantEntryId,
        toolCallId,
      },
      items: resolvedItems.map((entry, index) => ({
        agent: entry.agent,
        task: entry.item.task,
        mode: validated.mode,
        cwd: delivery === undefined ? ctx.cwd : delivery.worktree,
        ...(entry.item.name === undefined ? {} : { name: entry.item.name }),
        ...(entry.item.nodeId === undefined ? {} : { nodeId: entry.item.nodeId }),
        ...(delivery === undefined ? {} : { worktreePath: delivery.worktree }),
        resolvedThinking: execution[index]?.thinking as string,
        ...(execution[index]?.model === undefined ? {} : {
          resolvedModel: { provider: execution[index]?.model?.provider as string, id: execution[index]?.model?.id as string },
        }),
        ...ownerOf(ctx),
      })),
    }, (run) => deps.sdk.register(run.runId, ctx, agentDir()));
  } catch (error) {
    if (delivery !== undefined) for (const nodeId of claimedNodes) delivery.store.releaseClaim(nodeId, toolCallId);
    const message = error instanceof Error ? error.message : String(error);
    return errorText(message.includes('PERSISTENCE_FAILED') ? message : `PERSISTENCE_FAILED: ${message}`);
  }
  if (delivery !== undefined) {
    try {
      receiptDispatch(delivery.store, admitted.admission, validated.items);
    } catch (error) {
      return errorText(error instanceof SddError ? `${error.code}: ${error.message}` : String(error));
    }
  }
  const liveRuns = new Map(admitted.runs.map((run) => [run.runId, run]));
  const receipt: TaskReceipt = {
    version: 1,
    delegationId,
    goal: validated.goal,
    mode: validated.mode,
    items: admitted.admission.members.map((member) => {
      const rebuilt = admitted.created === false ? liveRuns.get(member.runId) : undefined;
      const replayed = rebuilt !== undefined && rebuilt.availability === 'unknown';
      return {
        index: member.index,
        ...(member.name === undefined ? {} : { name: member.name }),
        agentId: member.agentId,
        ref: { runId: member.runId, attemptId: member.initialAttemptId },
        outcome: replayed ? { kind: 'unavailable', reason: 'REPLAYED_AFTER_RESTART' } : { kind: 'admitted' },
      };
    }),
  };
  if (validated.mode === 'background' || admitted.created === false) {
    return text(receiptText(receipt), receipt);
  }
  // 前台等待前先发一次 admitted partial，避免卡片在首个成员终结前一直显示 pending。
  onUpdate?.(text(receiptText(receipt), receipt));
  let failed = false;
  for (const entry of receipt.items) {
    if (signal?.aborted === true) {
      entry.outcome = { kind: 'wait_cancelled' };
      failed = true;
      break;
    }
    const outcome = await waitFor(deps.service, entry.ref, signal);
    entry.outcome = outcome;
    if (outcome.kind === 'terminal') {
      if (outcome.result.state !== 'succeeded') failed = true;
    } else {
      failed = true;
    }
    onUpdate?.(text(receiptText(receipt), receipt));
  }
  return text(receiptText(receipt), receipt, failed);
}

type DeliveryResolution = { store: SddStore; worktree: string } | { error: string };

/**
 * SDD 交付绑定校验（H3-02a B）：owner、节点绑定、角色/schema、工作树与派发一次。
 * 只索引已提交 admission/attempt；不在此处派发任何任务。
 */
function resolveDelivery(cwd: string, deliveryId: string, ownerSessionId: string, resolvedItems: ReadonlyArray<{ item: TaskItem; agent: AgentDefinition }>, items: readonly TaskItem[]): DeliveryResolution {
  if (process.env.PI_SUBAGENTS_LEGACY_SDD !== '1') return { error: 'LEGACY_SDD_DISABLED: use Workflow v2 SDD; set PI_SUBAGENTS_LEGACY_SDD=1 only for read-only migration verification' };
  let store: SddStore;
  try {
    store = new SddStore(sddRoot(cwd), deliveryId);
  } catch (error) {
    return { error: `SDD_BINDING_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}` };
  }
  const identity = store.readIdentity();
  if (identity === undefined) return { error: `SDD_DELIVERY_NOT_INITIALIZED: run /subagents sdd init ${deliveryId} first` };
  if (identity.owner !== undefined && identity.owner.sessionId !== ownerSessionId) return { error: 'SDD_DELIVERY_FORBIDDEN: delivery belongs to another session' };
  const bindings = store.readBindings();
  const dispatches = store.readDispatches();
  if (items.some((item) => item.nodeId === undefined)) return { error: 'SDD_NODE_REQUIRED: every item in a delivery batch needs nodeId' };
  const seen = new Set<string>();
  for (const entry of resolvedItems) {
    const nodeId = entry.item.nodeId as string;
    if (seen.has(nodeId)) return { error: `SDD_NODE_DUPLICATE: ${nodeId}` };
    seen.add(nodeId);
    const binding = bindings[nodeId];
    if (binding === undefined) return { error: `SDD_NODE_NOT_BOUND: ${nodeId}` };
    if (binding.agentId !== entry.agent.id) return { error: `SDD_NODE_ROLE_MISMATCH: ${nodeId} is bound to ${binding.agentId}` };
    const schema = schemaForRoleOptional(entry.agent.id);
    const expected = schema === undefined ? NO_SCHEMA_SHA256 : SddStore.schemaHash(schema);
    if (binding.schemaSha256 !== expected) return { error: `SDD_SCHEMA_CHANGED: ${nodeId} was bound to another schema` };
    const existing = dispatches[nodeId];
    if (existing !== undefined) {
      return { error: `SDD_NODE_ALREADY_DISPATCHED: ${nodeId} already dispatched as ${existing.runId}/${existing.attemptId}` };
    }
  }
  const worktree = identity.git?.worktree ?? identity.base;
  return { store, worktree };
}

/** 把已提交 admission 的成员写入节点派发索引（幂等；重复派发同一 attempt 允许）。 */
function receiptDispatch(store: SddStore, admission: AdmissionRecord, items: readonly TaskItem[]): void {
  for (const member of admission.members) {
    if (member.nodeId === undefined) continue;
    const existing = store.readDispatches()[member.nodeId];
    if (existing !== undefined) {
      if (existing.runId === member.runId && existing.attemptId === member.initialAttemptId) continue;
      throw new SddError(`SDD_NODE_ALREADY_DISPATCHED: ${member.nodeId}`, 'SDD_NODE_ALREADY_DISPATCHED');
    }
    store.markDispatched({ nodeId: member.nodeId, runId: member.runId, attemptId: member.initialAttemptId });
  }
  void items;
}

export { runBatch as runTaskBatch };
