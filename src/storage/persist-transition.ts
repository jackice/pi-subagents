import type { AgentRun } from '../runtime/subagent-service.ts';
import { isTerminalState, type RunStore } from './run-store.ts';

/**
 * 运行记录落盘去重协调器：
 * - 只有 store.save() 成功后才记录已写入签名（写入失败必须允许后续重试）；
 * - 签名包含 state/cleanup/error，避免同一终态下的清理状态或持久化不确定性标记被去重跳过。
 * 返回 true 表示本次实际写入了磁盘。
 */
export function createPersistTransition(store: RunStore): (run: AgentRun, force?: boolean) => boolean {
  const persisted = new Map<string, string>();
  return (run, force = false) => {
    const key = `${run.runId}/${run.attemptId}`;
    const signature = `${run.state}\u0000${run.cleanup}\u0000${run.error ?? ''}`;
    if (!force && persisted.get(key) === signature) return false;
    store.save(run, { index: isTerminalState(run.state) });
    persisted.set(key, signature);
    return true;
  };
}
