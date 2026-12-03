import { GlobalCapacity } from './capacity.ts';

export interface ClaimInput {
  agentDir: string;
  ref: { runId: string; attemptId: string };
  /** manifest 中的 token；legacy manifest 缺省时不 claim。 */
  token: string | undefined;
  executor: { pid: number; start: string | null };
  maxSlots?: number;
}

/**
 * runner 启动时的容量 claim 守卫（H2.4）。
 * - token 匹配：把 reserved 槽绑定到 runner 身份并返回 claimed
 * - token 不匹配或已撤销：返回 rejected，调用方必须在任何模型/工具副作用前退出
 * - manifest 无 token（旧数据）：返回 skipped，保持旧运行可恢复
 */
export async function claimReservation(input: ClaimInput): Promise<'claimed' | 'rejected' | 'skipped'> {
  if (input.token === undefined) return 'skipped';
  const capacity = new GlobalCapacity(input.agentDir, input.maxSlots ?? 2);
  // 两个 runner 可能几乎同时启动；短暂锁竞争必须退避重试，不能把任务直接判失败。
  return (await capacity.claimAsync(input.ref, input.token, input.executor)) ? 'claimed' : 'rejected';
}
