import { randomUUID } from 'node:crypto';
import { REVIEW_SCHEMA, isReviewRole } from '../definitions/review-schema.ts';
import { normalizeModelInfo, selectionModelInfo } from './model-info.ts';
import type { AgentRun, RunInput, RunState } from './subagent-service.ts';

export const TERMINAL_RUN_STATES: readonly RunState[] = ['succeeded', 'failed', 'cancelled', 'interrupted'];

export function isTerminalRunState(state: RunState): boolean {
  return TERMINAL_RUN_STATES.includes(state);
}

/** 只读副本：usage 与 modelInfo 归一化，避免调用方修改内部状态。 */
export function copyRun(run: AgentRun): AgentRun {
  const { modelInfo: rawModelInfo, ...rest } = run;
  const modelInfo = normalizeModelInfo(rawModelInfo);
  return {
    ...rest,
    usage: { ...run.usage },
    ...(modelInfo === undefined ? {} : { modelInfo }),
  };
}

/** 按任务输入构造 queued 记录（不产生任何副作用）。 */
export function buildRunRecord(input: RunInput): AgentRun {
  const now = Date.now();
  const modelInfo = selectionModelInfo(input.agent, input.resolvedModel, input.resolvedThinking);
  const run: AgentRun = {
    runId: input.runId ?? randomUUID(),
    attemptId: input.attemptId ?? randomUUID(),
    agentId: input.agent.id,
    task: input.task,
    mode: input.mode,
    state: 'queued',
    cwd: input.cwd,
    tools: input.agent.tools,
    queuedAt: now,
    ...(input.sessionPath === undefined ? {} : { sessionPath: input.sessionPath }),
    ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.branchId === undefined ? {} : { branchId: input.branchId }),
    ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
    ...(input.worktreeLease === undefined ? {} : { worktreeLease: input.worktreeLease }),
    ...(input.worktreeRoot === undefined ? {} : { worktreeRoot: input.worktreeRoot }),
    ...(input.workspaceRef === undefined ? {} : { workspaceRef: input.workspaceRef }),
    ...(input.reusedFrom === undefined ? {} : { reusedFrom: input.reusedFrom }),
    ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
    ...(input.agentDigest === undefined ? {} : { agentDigest: input.agentDigest }),
    ...((input.genericSchema === true ? input.outputSchema : input.outputSchema ?? (isReviewRole(input.agent.id) ? REVIEW_SCHEMA : undefined)) === undefined ? {} : { outputSchema: input.outputSchema ?? (input.genericSchema === true ? undefined : REVIEW_SCHEMA) }),
    ...(input.genericSchema === true ? { genericSchema: true } : {}),
    ...(input.inputPaths === undefined ? {} : { inputPaths: [...input.inputPaths] }),
    ...(modelInfo === undefined ? {} : { modelInfo }),
    usage: { completeness: 'unknown' },
    cleanup: 'pending',
    revision: 1,
  };
  return run;
}
