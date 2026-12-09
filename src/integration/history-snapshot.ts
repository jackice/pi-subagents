import type { AgentRun } from '../runtime/subagent-service.ts';
import type { RunStore } from '../storage/run-store.ts';
import { isVisibleAttempt, type AttemptScope } from './attempt-access.ts';
import { HISTORY_USAGE } from './run-commands.ts';

const TERMINAL: Record<string, true> = { succeeded: true, failed: true, cancelled: true, interrupted: true };
export const HISTORY_SNAPSHOT_MAX = 500;

export interface HistoryRow {
  readonly runId: string;
  readonly attemptId: string;
  readonly agentId: string;
  readonly state: AgentRun['state'];
  readonly task: string;
  readonly timestamp: number;
  readonly timestampSource: 'endedAt' | 'queuedAt';
  /** 精确 Overview/Transcript 的授权数据；列表渲染不得复制 output/structured。 */
  readonly run: AgentRun;
}

export type HistorySnapshot =
  | {
    readonly kind: 'ok';
    readonly rows: readonly HistoryRow[];
    readonly total: number;
    readonly hasMore: boolean;
    readonly corrupt: number;
    readonly limit: number;
    readonly offset: number;
  }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'usage'; readonly message: string };

/**
 * 只读 History 快照：先授权、再终态筛选与稳定排序，最后分页。
 * 不触发存储修复/写入；未授权不伪装成空历史。
 */
export function buildHistorySnapshot(
  store: Pick<RunStore, 'readonlySnapshot'>,
  scope: AttemptScope | undefined,
  options: { limit: number; offset: number },
): HistorySnapshot {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > HISTORY_SNAPSHOT_MAX) {
    return { kind: 'usage', message: HISTORY_USAGE };
  }
  if (!Number.isSafeInteger(options.offset) || options.offset < 0) return { kind: 'usage', message: HISTORY_USAGE };
  if (scope === undefined) return { kind: 'forbidden' };

  const snapshot = store.readonlySnapshot((attempt) => isVisibleAttempt(attempt, scope));
  const rows = snapshot.attempts
    .filter((attempt) => TERMINAL[attempt.state] === true)
    .map((attempt): HistoryRow => {
      const timestampSource = attempt.endedAt === undefined ? 'queuedAt' : 'endedAt';
      return {
        runId: attempt.runId,
        attemptId: attempt.attemptId,
        agentId: attempt.agentId,
        state: attempt.state,
        task: attempt.task,
        timestamp: attempt.endedAt ?? attempt.queuedAt,
        timestampSource,
        run: attempt,
      };
    })
    .sort((left, right) => right.timestamp - left.timestamp
      || left.runId.localeCompare(right.runId)
      || left.attemptId.localeCompare(right.attemptId));
  const page = rows.slice(options.offset, options.offset + options.limit);
  return {
    kind: 'ok',
    rows: page,
    total: rows.length,
    hasMore: options.offset + page.length < rows.length,
    corrupt: snapshot.corrupt.length,
    limit: options.limit,
    offset: options.offset,
  };
}
