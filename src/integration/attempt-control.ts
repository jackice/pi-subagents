import { digestOf } from '../runtime/identity.ts';
import { SubagentRuntimeError, type AgentRun, type AttemptControlCommand, type AttemptControlOutcome, type SubagentService } from '../runtime/subagent-service.ts';
import { ControlError, type ControlStore, type ControlTarget } from '../storage/control-store.ts';

export type AttemptControlRequest = AttemptControlCommand & { ref: ControlTarget };
export type AttemptControlReceipt = AttemptControlOutcome & { ref: ControlTarget; commandId: string; run?: AgentRun };

const UNKNOWN_ACK = { state: 'unknown', reason: 'ACK_UNAVAILABLE' } as const;
const VERIFIED_ACK = 'ACK_VERIFIED';
const REJECTIONS = ['RUN_NOT_FOUND', 'ATTEMPT_MISMATCH', 'RUN_UNAVAILABLE', 'NOT_RUNNING'];
type VolatileRecord = { digest: string; outcome: AttemptControlOutcome };
const volatile = new WeakMap<SubagentService, Map<string, VolatileRecord>>();

/** 调用方必须先校验 owner/controller/branch；此处只准入一个命令并派发到固定 attempt。 */
export async function dispatchAttemptControl(
  { service, controls, ownerRef }: { service: SubagentService; controls?: ControlStore | undefined; ownerRef: string },
  request: AttemptControlRequest,
): Promise<AttemptControlReceipt> {
  const { ref: { runId, attemptId }, commandId, kind } = request;
  const ref = { runId, attemptId };
  const message = kind === 'steer' ? request.message : null;
  const payloadDigest = digestOf({ kind, ref, message });
  let local: VolatileRecord | undefined;
  if (controls !== undefined) {
    // 旧 Tool 与 Facade 历史记录分别以 kind / method 摘要，重放仍需匹配全部内容。
    const claim = controls.claim({ ownerRef, commandId, kind, target: ref, payloadDigest }, () => digestOf({ method: kind, ref, message }));
    if (!claim.created) {
      const { state, reason } = claim.record;
      // 旧收据可能只代表调用返回，并没有关联 runner ACK；不改原记录，也不重派。
      if (state === 'delivered') return reason === VERIFIED_ACK ? { ref, commandId, state } : { ref, commandId, ...UNKNOWN_ACK };
      if (state === 'accepted' && reason === undefined) return { ref, commandId, ...UNKNOWN_ACK };
      return { ref, commandId, state, ...(reason === undefined ? {} : { reason }) };
    }
  } else {
    let records = volatile.get(service);
    if (records === undefined) volatile.set(service, records = new Map());
    const key = JSON.stringify([ownerRef, commandId]);
    const replay = records.get(key);
    if (replay !== undefined) {
      if (replay.digest !== payloadDigest) throw new ControlError('CONTROL_CONFLICT', `command ${commandId} was recorded with a different control request`);
      return { ref, commandId, ...replay.outcome };
    }
    local = { digest: payloadDigest, outcome: UNKNOWN_ACK };
    records.set(key, local);
  }

  let outcome: AttemptControlOutcome = UNKNOWN_ACK;
  let run: AgentRun | undefined;
  const observation = { commandId, onReceipt: (receipt: AttemptControlOutcome) => { outcome = receipt; } };
  try {
    if (kind === 'cancel') run = await service.cancelExact(ref, observation);
    else await service.steerExact(ref, request.message, observation);
  } catch (error) {
    outcome = error instanceof SubagentRuntimeError && REJECTIONS.includes(error.code)
      ? { state: 'rejected', reason: error.code }
      : UNKNOWN_ACK;
  }
  if (outcome.state === 'accepted' && outcome.reason === undefined) outcome = { state: 'accepted', reason: 'CONTROL_ACCEPTED' };
  if (controls !== undefined) {
    controls.settle({ ownerRef, commandId, ...outcome, ...(outcome.state === 'delivered' ? { reason: VERIFIED_ACK } : {}) });
  } else if (local !== undefined) local.outcome = outcome;
  return { ref, commandId, ...outcome, ...(run === undefined ? {} : { run }) };
}
