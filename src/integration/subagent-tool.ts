import { homedir } from 'node:os';
import path from 'node:path';
import { defineTool, type ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { agentDigest, findAgentDefinition, loadAgentDefinitions, resolveSkillManifest, type AgentDefinition } from '../definitions/agents.ts';
import { SubagentRuntimeError, isMutatingAgent, type AgentRun, type RunUsage, type SubagentService } from '../runtime/subagent-service.ts';
import { READ_ONLY_TOOLS } from '../runtime/read-scope.ts';
import { mergeModelInfo, type AttemptModelInfo } from '../runtime/model-info.ts';
import type { SdkRunBackend } from '../runtime/sdk-backend.ts';
import { resolveModelForDetached, resolveThinkingForDetached } from '../runtime/sdk-backend.ts';
import type { AdmissionStore, AdmissionRecord } from '../storage/admission-store.ts';
import { resolveTaskOrigin } from './delegation.ts';
import { canonicalJson, deriveControlId, deriveDelegationId, deriveRequestId, digestOf, TASK_NAMESPACE, uuidV5, type TaskOrigin } from '../runtime/identity.ts';
import { schema, validateTaskParams, TaskValidationError, type Params, type TaskItem } from './tool-schema.ts';
import type { ControlTarget, ControlStore } from '../storage/control-store.ts';
import { createTaskCardRenderers } from '../ui/tool-card.ts';
import type { OwnerStore } from '../storage/owner-store.ts';
import { assertAttemptController, assertVisibleAttempt, currentAttemptScope, listVisibleAttempts, requireAttemptScope, resolveControlTarget, resolveVisibleAttempt } from './attempt-access.ts';
import { dispatchAttemptControl } from './attempt-control.ts';

export interface SubagentToolDeps {
  service: SubagentService;
  sdk: ReturnType<typeof import('../runtime/sdk-backend.ts').createSdkRunBackend>;
  admissions?: AdmissionStore;
  controls?: ControlStore;
  owners?: OwnerStore;
  readAttempt?: (ref: ControlTarget) => AgentRun | undefined;
  getActiveSessionManager?: () => ExtensionToolContext['sessionManager'] | undefined;
}

interface TaskReceiptProgress {
  state: string;
  availability: 'known' | 'unknown';
  usage?: Readonly<RunUsage>;
  modelInfo?: AttemptModelInfo;
  lastTool?: string;
}

interface TaskReceiptItem {
  index: number;
  name?: string;
  agentId: string;
  ref: { runId: string; attemptId: string };
  outcome: { kind: 'admitted' } | { kind: 'terminal'; result: AgentRun } | { kind: 'unavailable'; reason: string } | { kind: 'wait_cancelled' };
  /** 仅实时 onUpdate 携带；历史 receipt 不写这份快照。 */
  progress?: TaskReceiptProgress;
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

function parentToolSet(ctx: { tools?: ReadonlyArray<{ name: string }> }): ReadonlySet<string> | undefined {
  if (!Array.isArray(ctx.tools) || ctx.tools.length === 0) return undefined;
  return new Set(ctx.tools.map((tool) => tool.name));
}

function constrainAgentTools(agent: AgentDefinition, parentTools: ReadonlySet<string> | undefined): AgentDefinition {
  return parentTools === undefined ? agent : { ...agent, tools: agent.tools.filter((tool) => parentTools.has(tool)) };
}

function bindingInfo(ctx: { cwd: string; isProjectTrusted(): boolean }, agent: AgentDefinition, parentTools?: ReadonlySet<string>): { agentDigest: string; revalidateAgent: () => string } {
  const effective = (candidate: AgentDefinition): AgentDefinition => parentTools === undefined ? candidate : { ...candidate, tools: candidate.tools.filter((tool) => parentTools.has(tool)) };
  const current = effective(agent);
  return {
    agentDigest: agentDigest(current, resolveSkillManifest({ agentDir: agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: current })),
    revalidateAgent: () => {
      const latest = findAgentDefinition(loadDefinitions(ctx), agent.id);
      if (latest === undefined) throw new Error(`agent not found: ${agent.id}`);
      const constrained = effective(latest);
      return agentDigest(constrained, resolveSkillManifest({ agentDir: agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: constrained }));
    },
  };
}

function ownerOf(ctx: { sessionManager?: { getSessionId(): string; getLeafId(): string | null } }): { sessionId?: string; branchId?: string } {
  if (ctx.sessionManager === undefined) return {};
  const branchId = ctx.sessionManager.getLeafId();
  return { sessionId: ctx.sessionManager.getSessionId(), ...(branchId === null ? {} : { branchId }) };
}

function originOf(ctx: { sessionManager?: ExtensionToolContext['sessionManager'] }, toolCallId: string): { origin: TaskOrigin } | { reason: string } {
  if (ctx.sessionManager === undefined) return { reason: 'MISSING_SESSION_MANAGER' };
  const resolved = resolveTaskOrigin(ctx.sessionManager, toolCallId, 'task', { nestedParentNames: ['workflow'] });
  return resolved.ok ? { origin: resolved.origin } : { reason: resolved.reason };
}

function isMutating(agent: AgentDefinition): boolean {
  return isMutatingAgent(agent);
}

function needsWorktree(items: ReadonlyArray<{ agent: AgentDefinition; workspaceRef?: { workspaceId: string; generation: number } | undefined }>, mode: string): string | undefined {
  const mutating = items.filter((item) => isMutating(item.agent));
  if (mutating.length === 0) return undefined;
  const independent = mutating.every((item) => item.workspaceRef !== undefined);
  if (mode === 'background' && !independent) return 'background mutating tasks require an authorized independent worktree (trusted SDD path)';
  if (items.length > 1 && !independent) return 'mutating tasks cannot run in a read-only batch; run a single foreground task';
  return undefined;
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

/** 前台等待被取消时：持久登记取消命令并等待精确 attempt 终止，不让 writer 继续修改共享 cwd。 */
async function cancelForeground(deps: SubagentToolDeps, ownerRef: string, refs: ReadonlyArray<{ runId: string; attemptId: string }>): Promise<void> {
  for (const ref of refs) {
    const current = deps.service.get(ref.runId);
    if (current === undefined || current.attemptId !== ref.attemptId) continue;
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(current.state)) continue;
    const commandId = uuidV5(TASK_NAMESPACE, canonicalJson(['task-foreground-cancel', ownerRef, ref.runId, ref.attemptId]));
    await dispatchAttemptControl({ service: deps.service, controls: deps.controls, ownerRef }, { commandId, ref, kind: 'cancel' });
  }
  await Promise.all(refs.map((ref) => waitFor(deps.service, ref).catch(() => ({ kind: 'unavailable' as const, reason: 'CANCEL_SETTLE_FAILED' }))));
}

function receiptText(receipt: TaskReceipt): string {
  return JSON.stringify(modelFacingReceipt(receipt), null, 2);
}

/** 模型可见文本保持旧字段集；UI details 仍持有完整 AgentRun（含 modelInfo）。 */
export function modelFacingReceipt(receipt: TaskReceipt): TaskReceipt {
  return {
    ...receipt,
    items: receipt.items.map((item) => {
      const outcome = item.outcome.kind === 'terminal'
        ? { kind: 'terminal' as const, result: withoutRunModel(item.outcome.result) }
        : item.outcome;
      return {
        index: item.index,
        agentId: item.agentId,
        ref: item.ref,
        outcome,
        ...(item.name === undefined ? {} : { name: item.name }),
        ...(item.progress === undefined ? {} : { progress: withoutProgressModel(item.progress) }),
      };
    }),
  };
}

function withoutRunModel(run: AgentRun): AgentRun {
  const { modelInfo: _modelInfo, ...result } = run;
  return result;
}

function withoutProgressModel(progress: TaskReceiptProgress): TaskReceiptProgress {
  const { modelInfo: _modelInfo, ...result } = progress;
  return result;
}

/** 每次 onUpdate 都给新对象，历史 payload 不被后续事件原地改写。 */
function receiptCopy(receipt: TaskReceipt): TaskReceipt {
  return {
    ...receipt,
    items: receipt.items.map((item) => {
      if (item.progress === undefined) return { ...item };
      const modelInfo = item.progress.modelInfo === undefined ? undefined : mergeModelInfo(undefined, item.progress.modelInfo);
      return {
        ...item,
        progress: {
          ...item.progress,
          ...(item.progress.usage === undefined ? {} : { usage: { ...item.progress.usage } }),
          ...(modelInfo === undefined ? {} : { modelInfo }),
        },
      };
    }),
  };
}

function progressOf(run: AgentRun): TaskReceiptProgress {
  return {
    state: run.state,
    availability: run.availability ?? 'known',
    usage: { ...run.usage },
    ...(run.modelInfo === undefined ? {} : { modelInfo: run.modelInfo }),
    ...(run.lastTool === undefined ? {} : { lastTool: run.lastTool }),
  };
}

/** 只是否变化做去重，避免同 revision 的重复事件触发重绘。 */
function progressKey(progress: TaskReceiptProgress): string {
  return JSON.stringify([progress.state, progress.availability, progress.lastTool, progress.usage]);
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
export function createTaskTool(deps: SubagentToolDeps) {
  return defineTool({
    name: 'task',
    label: 'Task',
    description: 'Delegate work or inspect attempts. Run shape: {action:"run", goal, mode:"foreground"|"background", tasks:[{agent, task, name?}]}. Other actions: list, status, cancel, steer, resume, follow_up. Do not send flat {agent,task} fields.',
    parameters: schema,
    promptSnippet: 'task: delegate with {action:"run", goal, mode, tasks:[{agent, task, name?}]}',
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
          const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
          if (validated.ref !== undefined) {
            const run = resolveVisibleAttempt(scope, validated.ref, (id) => deps.service.get(id), deps.readAttempt);
            return text(formatRun(run), run);
          }
          const runs = listVisibleAttempts(deps.service, scope);
          return text(JSON.stringify(runs.map((run) => summarize(run)), null, 2), { runs });
        }
        if (validated.kind === 'wait') {
          resolveControlTarget(currentAttemptScope(ctx.sessionManager), validated.ref, (id) => deps.service.get(id));
          const outcome = await waitFor(deps.service, validated.ref, signal);
          if (outcome.kind === 'wait_cancelled') return errorText('WAIT_CANCELLED: observation aborted; execution state unchanged');
          if (outcome.kind !== 'terminal') return errorText(`UNAVAILABLE: ${outcome.reason}`);
          return visibleTerminalText(deps, ctx, outcome.result);
        }
        if (validated.kind === 'cancel' || validated.kind === 'steer') {
          const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
          assertAttemptController(deps.owners, scope.sessionId);
          resolveControlTarget(scope, validated.ref, (id) => deps.service.get(id));
          const origin = originOf(ctx, toolCallId);
          const commandId = 'origin' in origin
            ? deriveControlId(origin.origin, validated.kind, validated.ref)
            : uuidV5(TASK_NAMESPACE, canonicalJson(['control', scope.sessionId, toolCallId, validated.kind, validated.ref]));
          const command = validated.kind === 'cancel' ? { kind: 'cancel' as const } : { kind: 'steer' as const, message: validated.message };
          const { state, reason, ref } = await dispatchAttemptControl(
            { service: deps.service, controls: deps.controls, ownerRef: scope.sessionId },
            { commandId, ref: validated.ref, ...command },
          );
          const receipt = { version: 1, commandId, ref, action: validated.kind, state, ...(reason === undefined ? {} : { reason }) };
          return text(JSON.stringify(receipt, null, 2), receipt, state === 'rejected');
        }
        if (validated.kind === 'resume' || validated.kind === 'follow_up') {
          const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
          assertAttemptController(deps.owners, scope.sessionId);
          const resolvedOrigin = originOf(ctx, toolCallId);
          if (!('origin' in resolvedOrigin)) return errorText(`IDENTITY_UNAVAILABLE: ${resolvedOrigin.reason}`);
          const origin = resolvedOrigin.origin;
          const owner = { sessionId: origin.ownerSessionId, branchId: origin.parentAssistantEntryId };
          assertVisibleAttempt(owner, scope);
          // 重放先于 attempt 匹配：resume 成功后 run 的当前 attempt 已经变化。
          const replayRequestId = deriveRequestId(origin, validated.kind, -1);
          const replayExisting = deps.admissions?.findByRequest(replayRequestId)[0];
          if (replayExisting !== undefined) {
            assertVisibleAttempt(replayExisting.owner, scope);
            const member = replayExisting.members[0];
            const live = member === undefined ? undefined : deps.service.get(member.runId);
            if (member === undefined || live === undefined || live.attemptId !== member.initialAttemptId) {
              return errorText(`REPLAY_UNAVAILABLE: committed resume attempt ${member?.initialAttemptId ?? '?'} is not loaded; use status with the exact ref`);
            }
            assertVisibleAttempt(live, scope);
            if (replayExisting.mode === 'foreground' && (live.state === 'queued' || live.state === 'starting' || live.state === 'running')) {
              const outcome = await waitFor(deps.service, refOf(live), signal);
              return outcome.kind === 'terminal' ? visibleTerminalText(deps, ctx, outcome.result) : errorText('UNAVAILABLE: replay attempt did not reach a terminal state');
            }
            return text(formatRun(live), live);
          }
          if (signal?.aborted === true) return errorText('CANCELLED: task aborted before admission');
          const previous = resolveControlTarget(scope, validated.ref, (id) => deps.service.get(id));
          if (previous.cleanup !== 'confirmed') return errorText('RESUME_UNSAFE: cleanup is not confirmed for the source attempt');
          const allowed = validated.kind === 'follow_up' ? ['succeeded'] : ['failed', 'cancelled', 'interrupted'];
          if (validated.kind === 'follow_up' && previous.reuseKey !== undefined) return errorText('INVALID_STATE: reused result handle cannot be followed up');
          if (!allowed.includes(previous.state)) return errorText(`run is not ${validated.kind === 'follow_up' ? 'follow-up-able' : 'resumable'} in state ${previous.state}`);
          if (previous.sessionPath === undefined) return errorText('NO_SESSION: source attempt has no resumable session');
          const rawAgent = findAgentDefinition(loadDefinitions(ctx), previous.agentId);
          if (rawAgent === undefined) return errorText(`agent not found: ${previous.agentId}`);
          const parentTools = parentToolSet(ctx);
          const baseAgent = constrainAgentTools(rawAgent, parentTools);
          const agent = narrowToEffectiveSpec(baseAgent, previous);
          if (agent.tools.length === 0) return errorText(`FORBIDDEN: inherited permissions expose no tools for agent ${rawAgent.id}`);
          const priorAccess = previous.access ?? (previous.tools.some((tool) => !READ_ONLY_TOOLS.includes(tool)) ? 'write' : 'read');
          const mode = validated.mode ?? previous.mode;
          const requestId = deriveRequestId(origin, validated.kind, -1);
          const delegationId = deriveDelegationId(origin, validated.kind);
          const requestDigest = digestOf({
            action: validated.kind, runId: previous.runId, sourceAttempt: previous.attemptId, task: validated.task, mode,
            access: priorAccess, tools: [...previous.tools].sort(),
            workspace: previous.workspaceRef ?? null, schema: previous.outputSchema ?? null,
            worktree: previous.worktreePath ?? null, sessionPath: previous.sessionPath ?? null,
          });
          const revalidateAgent = (): string => {
            const latest = findAgentDefinition(loadDefinitions(ctx), previous.agentId);
            if (latest === undefined) throw new Error(`agent not found: ${previous.agentId}`);
            const inherited = narrowToEffectiveSpec(constrainAgentTools(latest, parentTools), previous);
            return agentDigest(inherited, resolveSkillManifest({ agentDir: agentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), agent: inherited }));
          };
          const ownerGeneration = deps.owners?.read(origin.ownerSessionId)?.generation;
          const admitted = deps.service.admitBatch({
            delegationId, requestId, requestDigest,
            ...(deps.owners?.read(origin.ownerSessionId)?.state === 'active' && priorAccess === 'read' ? { localReadOnly: true } : { ownerless: true }),
            goal: `${validated.kind} ${previous.runId}`.slice(0, 1024),
            mode,
            genericSchema: previous.genericSchema === true,
            owner: {
              ...owner,
              parentEntryId: origin.parentAssistantEntryId,
              toolCallId,
            },
            items: [{
              agent,
              task: validated.task,
              mode,
              cwd: previous.cwd,
              runId: previous.runId,
              access: priorAccess,
              ...(ownerGeneration === undefined ? {} : { ownerGeneration }),
              extensions: agent.extensions ?? [],
              extensionPaths: agent.extensionPaths ?? [],
              agentDigest: revalidateAgent(),
              revalidateAgent,
              ...owner,
              ...(previous.sessionPath === undefined ? {} : { sessionPath: previous.sessionPath }),
              ...(previous.workspaceRef === undefined ? {} : { workspaceRef: previous.workspaceRef }),
              ...(previous.genericSchema === true ? { genericSchema: true } : {}),
              ...(previous.inputPaths === undefined ? {} : { inputPaths: previous.inputPaths }),
              ...(previous.inputDigests === undefined ? {} : { inputDigests: previous.inputDigests }),
              ...(previous.worktreePath === undefined ? {} : { worktreePath: previous.worktreePath }),
              ...(previous.worktreeLease === undefined ? {} : { worktreeLease: previous.worktreeLease }),
              ...(previous.worktreeRoot === undefined ? {} : { worktreeRoot: previous.worktreeRoot }),
              parentRunId: previous.runId,
              reusedFrom: { runId: previous.runId, attemptId: previous.attemptId },
              ...(previous.outputSchema === undefined ? {} : { outputSchema: previous.outputSchema }),
            }],
          }, (run) => deps.sdk.register(run.runId, ctx, agentDir()));
          const created = admitted.runs[0] as AgentRun;
          onUpdate?.(text(`task ${validated.kind} ${created.runId} ${created.state}`, created));
          if (mode === 'foreground') {
            let last = '';
            const unsubscribe = deps.service.subscribeAttempts([refOf(created)], (run) => {
              const progress = progressOf(run);
              const key = progressKey(progress);
              if (key === last) return;
              last = key;
              onUpdate?.(text(`task ${validated.kind} ${run.runId} ${run.state}`, { ...run, progress }));
            });
            try {
              const outcome = await waitFor(deps.service, refOf(created), signal);
              if (outcome.kind === 'terminal') return visibleTerminalText(deps, ctx, outcome.result);
              if (outcome.kind === 'unavailable') return errorText(`UNAVAILABLE: ${outcome.reason}`);
              await cancelForeground(deps, owner.sessionId ?? origin.ownerSessionId, [refOf(created)]);
              const settled = await waitFor(deps.service, refOf(created));
              return settled.kind === 'terminal' ? visibleTerminalText(deps, ctx, settled.result) : errorText('WAIT_CANCELLED: foreground attempt did not settle after cancel');
            } finally {
              unsubscribe();
            }
          }
          return text(formatRun(created), created);
        }
        return await runBatch(deps, validated, toolCallId, ctx, signal, onUpdate);
      } catch (error) {
        return errorText(error instanceof SubagentRuntimeError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error));
      }
    },
  });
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
    availability: run.availability,
    cleanup: run.cleanup,
  }, null, 2);
}

function terminalText(run: AgentRun): ReturnType<typeof text> {
  return text(formatRun(run), run, run.state !== 'succeeded');
}

function visibleTerminalText(deps: SubagentToolDeps, ctx: ExtensionToolContext, run: AgentRun): ReturnType<typeof text> {
  const manager = deps.getActiveSessionManager === undefined ? ctx.sessionManager : deps.getActiveSessionManager();
  assertVisibleAttempt(run, currentAttemptScope(manager));
  return terminalText(run);
}

async function runBatch(
  deps: SubagentToolDeps,
  validated: Extract<ReturnType<typeof validateTaskParams>, { kind: 'run' }>,
  toolCallId: string,
  ctx: ExtensionToolContext,
  signal: AbortSignal | undefined,
  onUpdate: ((result: ReturnType<typeof text>) => void) | undefined,
) {
  if (signal?.aborted === true) return errorText('CANCELLED: task aborted before admission');
  const resolved = originOf(ctx, toolCallId);
  if (!('origin' in resolved)) return errorText(`IDENTITY_UNAVAILABLE: ${resolved.reason}; mutating task dispatch requires a persisted assistant tool call`);
  const origin = resolved.origin;
  const definitions = loadDefinitions(ctx);
  const parentTools = parentToolSet(ctx);
  const resolvedItems: Array<{ item: TaskItem; agent: AgentDefinition }> = [];
  for (const item of validated.items) {
    const agent = findAgentDefinition(definitions, item.agent);
    if (agent === undefined) return errorText(`agent not found: ${item.agent}`);
    const effectiveAgent = constrainAgentTools(agent, parentTools);
    if (parentTools !== undefined && effectiveAgent.tools.length === 0) return errorText(`FORBIDDEN: parent permissions expose no tools for agent ${agent.id}`);
    resolvedItems.push({ item, agent: effectiveAgent });
  }
  let validatedWorkspaceRef = validated.kind === 'run' ? validated.workspaceRef : undefined;
  if (validatedWorkspaceRef === undefined && process.env.PI_SUBAGENTS_WORKSPACE_REF !== undefined) {
    try {
      const parsed = JSON.parse(process.env.PI_SUBAGENTS_WORKSPACE_REF) as { workspaceId?: unknown; generation?: unknown };
      if (typeof parsed.workspaceId === 'string' && Number.isInteger(parsed.generation) && (parsed.generation as number) > 0) {
        validatedWorkspaceRef = { workspaceId: parsed.workspaceId, generation: parsed.generation as number };
      }
    } catch { /* invalid env is ignored; normal worktree rules still apply */ }
  }
  // 普通模型调用没有任意 worktree 入口。
  const worktreeError = needsWorktree(resolvedItems.map((entry) => ({ agent: entry.agent, ...(validatedWorkspaceRef === undefined ? {} : { workspaceRef: validatedWorkspaceRef }) })), validated.mode);
  if (worktreeError !== undefined) return errorText(`WORKTREE_REQUIRED: ${worktreeError}`);
  const ownerRecord = deps.owners?.read(origin.ownerSessionId);
  const readOnlyItems = resolvedItems.every((entry) => !isMutating(entry.agent));
  if (ownerRecord?.state === 'active' && !readOnlyItems) {
    return errorText('FORBIDDEN: active owner requires the trusted Facade controller token for mutating tasks');
  }
  const delegationId = deriveDelegationId(origin, 'run');
  const requestId = deriveRequestId(origin, 'run', -1);
  const requestDigest = digestOf({ action: 'run', goal: validated.goal, mode: validated.mode, items: validated.items.map((item) => ({ agent: item.agent, task: item.task, name: item.name ?? null })) });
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
      ...(ownerRecord?.state === 'active' && readOnlyItems ? { localReadOnly: true } : { ownerless: true }),
      requestDigest,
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
        cwd: validatedWorkspaceRef === undefined ? ctx.cwd : (deps.service.workspaceRoot?.(validatedWorkspaceRef) ?? ctx.cwd),
        access: isMutating(entry.agent) ? 'write' as const : 'read' as const,
        ...(ownerRecord?.generation === undefined ? {} : { ownerGeneration: ownerRecord.generation }),
        extensions: entry.agent.extensions ?? [],
        extensionPaths: entry.agent.extensionPaths ?? [],
        ...bindingInfo(ctx, entry.agent, parentTools),
        ...(entry.item.name === undefined ? {} : { name: entry.item.name }),
        ...(validatedWorkspaceRef === undefined ? {} : { workspaceRef: validatedWorkspaceRef }),
        resolvedThinking: execution[index]?.thinking as string,
        ...(execution[index]?.model === undefined ? {} : {
          resolvedModel: { provider: execution[index]?.model?.provider as string, id: execution[index]?.model?.id as string },
        }),
        ...ownerOf(ctx),
      })),
    }, (run) => deps.sdk.register(run.runId, ctx, agentDir()));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return errorText(message.includes('PERSISTENCE_FAILED') ? message : `PERSISTENCE_FAILED: ${message}`);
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
  onUpdate?.(text(receiptText(receiptCopy(receipt)), receiptCopy(receipt)));
  // 已准入成员立即可观察：任一成员终结立即刷新，不等待前序成员。
  const lastProgress = new Map<string, string>();
  const unsubscribe = deps.service.subscribeAttempts(receipt.items.map((item) => item.ref), (run) => {
    const item = receipt.items.find((entry) => entry.ref.runId === run.runId && entry.ref.attemptId === run.attemptId);
    if (item === undefined) return;
    const progress = progressOf(run);
    const key = progressKey(progress);
    if ((lastProgress.get(item.ref.runId) ?? '') === key) return;
    lastProgress.set(item.ref.runId, key);
    item.progress = progress;
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state)) item.outcome = { kind: 'terminal', result: run };
    const snapshot = receiptCopy(receipt);
    onUpdate?.(text(receiptText(snapshot), snapshot));
  });
  let outcomes: WaitOutcome[];
  try {
    outcomes = await Promise.all(receipt.items.map((entry) => (
      signal?.aborted === true ? Promise.resolve<WaitOutcome>({ kind: 'wait_cancelled' }) : waitFor(deps.service, entry.ref, signal)
    )));
  } finally {
    unsubscribe();
  }
  if (outcomes.some((outcome) => outcome.kind === 'wait_cancelled')) {
    const unresolved = receipt.items.filter((entry, index) => outcomes[index]?.kind === 'wait_cancelled');
    await cancelForeground(deps, origin.ownerSessionId, unresolved.map((entry) => entry.ref));
    const settled = await Promise.all(unresolved.map((entry) => waitFor(deps.service, entry.ref)));
    let cursor = 0;
    outcomes = outcomes.map((outcome) => outcome.kind === 'wait_cancelled' ? (settled[cursor++] ?? outcome) : outcome);
  }
  let failed = false;
  for (const [index, outcome] of outcomes.entries()) {
    const entry = receipt.items[index];
    if (entry === undefined) continue;
    delete entry.progress;
    entry.outcome = outcome;
    if (outcome.kind === 'terminal') {
      if (outcome.result.state !== 'succeeded') failed = true;
    } else {
      failed = true;
    }
  }
  const final = receiptCopy(receipt);
  return text(receiptText(final), final, failed);
}

export { runBatch as runTaskBatch };
