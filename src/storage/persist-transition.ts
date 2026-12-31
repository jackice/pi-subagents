import type { AgentRun } from '../runtime/subagent-service.ts';
import { isTerminalState, type RunStore } from './run-store.ts';

export interface PersistTransitionResult {
  readonly written: boolean;
  /** Authoritative post-transaction snapshot returned by RunStore. */
  readonly run: AgentRun;
}

/**
 * 运行记录落盘去重协调器：
 * - 只有 store.save() 成功后才记录已写入签名（写入失败必须允许后续重试）；
 * - 签名包含 state/cleanup/error，避免同一终态下的清理状态或持久化不确定性标记被去重跳过；
 * - commit() preserves the authoritative snapshot for callers that publish terminal results.
 */
export function createPersistTransition(store: RunStore): ((run: AgentRun, force?: boolean) => boolean) & {
  commit(run: AgentRun, force?: boolean, options?: { expectedRevision?: number; trustedTerminal?: boolean }): PersistTransitionResult;
} {
  const persisted = new Map<string, string>();
  const commit = (run: AgentRun, force = false, options: { expectedRevision?: number; trustedTerminal?: boolean } = {}): PersistTransitionResult => {
    const key = `${run.runId}/${run.attemptId}`;
    const signature = `${run.state}\u0000${run.cleanup}\u0000${run.error ?? ''}`;
    if (!force && persisted.get(key) === signature) return { written: false, run };
    const authoritative = store.save(run, { index: isTerminalState(run.state), ...options });
    persisted.set(key, `${authoritative.state}\u0000${authoritative.cleanup}\u0000${authoritative.error ?? ''}`);
    return { written: true, run: authoritative };
  };
  return Object.assign((run: AgentRun, force = false): boolean => commit(run, force).written, { commit });
}
