interface BranchReader {
  getSessionId(): string;
  getBranch(): readonly { id: string }[];
  getLeafId(): string | null;
}

/**
 * 只读观察身份：会话、生命周期 generation 与打开时的分支路径。
 * 与控制 token 分离；本类型不允许进入 cancel/steer 的严格等值校验。
 */
export interface ObservationIdentity {
  readonly sessionId: string;
  readonly generation: number;
  /** 打开时从根到 leaf 的分支路径（entry ID 顺序）。 */
  readonly path: readonly string[];
  readonly leaf: string | null;
}

export type ObservationState = 'continuing' | 'invalidated';

export function captureObservationIdentity(
  manager: Partial<BranchReader> | undefined,
  generation: number,
): ObservationIdentity | undefined {
  const sessionId = manager?.getSessionId?.();
  if (sessionId === undefined || sessionId.length === 0 || manager?.getBranch === undefined) return undefined;
  const path = Object.freeze(manager.getBranch().map((entry) => entry.id));
  return Object.freeze({
    sessionId,
    generation,
    path,
    leaf: manager.getLeafId?.() ?? null,
  });
}

/**
 * 同分支正常追加（当前路径以前一路径为前缀）继续观察；回退、切支、
 * 换会话、generation 变化或 lineage 不可证明时一律失效，不猜测。
 */
export function observationState(
  previous: ObservationIdentity,
  manager: Partial<BranchReader> | undefined,
  generation: number,
): ObservationState {
  const current = captureObservationIdentity(manager, generation);
  if (current === undefined) return 'invalidated';
  if (current.sessionId !== previous.sessionId || current.generation !== previous.generation) return 'invalidated';
  if (current.path.length < previous.path.length) return 'invalidated';
  for (let index = 0; index < previous.path.length; index += 1) {
    if (current.path[index] !== previous.path[index]) return 'invalidated';
  }
  return 'continuing';
}
