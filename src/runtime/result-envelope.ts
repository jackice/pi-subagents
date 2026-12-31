import type { BackendResult, RunState } from './subagent-service.ts';
import { normalizeModelInfo } from './model-info.ts';
import { sdkCheckSchema } from './sdk-compat.ts';

/** 执行结果证据的严格 envelope 版本（H2-01 / 审查 #11）。 */
export const RESULT_VERSION = 1;

export interface ResultEnvelope extends BackendResult {
  version: typeof RESULT_VERSION;
  runId: string;
  attemptId: string;
  nonce?: string;
}

export type ParsedResult =
  | { ok: true; result: BackendResult }
  | { ok: false; reason: string };

/**
 * 结果文件必须带版本与 run/attempt 身份，且形状合法。
 * `{}`、`null`、形状错误、身份不符都不能被当作"没有 error 即成功"。
 */
export function parseResultEnvelope(value: unknown, expected: { runId: string; attemptId: string; nonce?: string; outputSchema?: Record<string, unknown> }): ParsedResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'result is not an object' };
  const record = value as Record<string, unknown>;
  if (record.version !== RESULT_VERSION) return { ok: false, reason: `unsupported result version: ${String(record.version)}` };
  if (record.runId !== expected.runId) return { ok: false, reason: `result runId mismatch: ${String(record.runId)}` };
  if (record.attemptId !== expected.attemptId) return { ok: false, reason: `result attemptId mismatch: ${String(record.attemptId)}` };
  if (expected.nonce !== undefined && record.nonce !== expected.nonce) {
    return { ok: false, reason: `result nonce mismatch: ${String(record.nonce)}` };
  }
  if (record.error !== undefined && (typeof record.error !== 'string' || record.error.length === 0)) return { ok: false, reason: 'result error must be a non-empty string' };
  if (record.output !== undefined && typeof record.output !== 'string') return { ok: false, reason: 'result output must be a string' };
  if (record.sessionPath !== undefined && (typeof record.sessionPath !== 'string' || record.sessionPath.length === 0)) {
    return { ok: false, reason: 'result sessionPath must be a non-empty string' };
  }
  if (record.usage !== undefined) {
    const usageProblem = usageOf(record.usage);
    if (usageProblem !== undefined) return { ok: false, reason: usageProblem };
  }
  if (record.cleanup !== undefined && record.cleanup !== 'confirmed' && record.cleanup !== 'unknown') {
    return { ok: false, reason: 'result cleanup must be confirmed or unknown' };
  }
  if (record.error === undefined) {
    // 成功结果必须携带可验证输出；空 envelope 不能冒充成功。
    if (typeof record.output !== 'string' || record.output.trim().length === 0) {
      return { ok: false, reason: 'successful result has no output' };
    }
    if (expected.outputSchema !== undefined) {
      if (record.structured === undefined || !sdkCheckSchema(expected.outputSchema, record.structured)) {
        return { ok: false, reason: 'successful structured result does not match the admitted schema' };
      }
      let parsedOutput: unknown;
      try {
        parsedOutput = JSON.parse(record.output) as unknown;
      } catch {
        return { ok: false, reason: 'successful structured output is not the verified JSON payload' };
      }
      if (JSON.stringify(parsedOutput) !== JSON.stringify(record.structured)) {
        return { ok: false, reason: 'structured result does not match the emitted output' };
      }
    }
  }
  const modelInfo = normalizeModelInfo(record.modelInfo);
  const observation = observationOf(record.observation);
  const result: BackendResult = {
    ...(record.output === undefined ? {} : { output: record.output as string }),
    ...(record.structured === undefined ? {} : { structured: record.structured }),
    ...(record.error === undefined ? {} : { error: record.error as string }),
    ...(record.sessionPath === undefined ? {} : { sessionPath: record.sessionPath as string }),
    ...(record.usage === undefined ? {} : { usage: record.usage as NonNullable<BackendResult['usage']> }),
    ...(record.cleanup === 'confirmed' || record.cleanup === 'unknown' ? { cleanup: record.cleanup } : {}),
    ...(modelInfo === undefined ? {} : { modelInfo }),
    ...(observation === undefined ? {} : { observation }),
  };
  return { ok: true, result };
}

function usageOf(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'result usage must be an object';
  const usage = value as Record<string, unknown>;
  if (usage.completeness !== undefined && usage.completeness !== 'complete' && usage.completeness !== 'partial' && usage.completeness !== 'unknown') {
    return 'result usage.completeness is invalid';
  }
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'modelRequests'] as const) {
    const item = usage[key];
    if (item !== undefined && (typeof item !== 'number' || !Number.isFinite(item) || item < 0)) {
      return `result usage.${key} must be a non-negative finite number`;
    }
  }
  return undefined;
}

export interface AdoptedTerminalDecision {
  readonly state: RunState;
  /** Whether late result content may become the formal attempt snapshot. */
  readonly adoptResult: boolean;
}

/**
 * Single reducer for durable/reattach adoption of a result file.
 * An accepted cancel (persisted cancelling state) can never turn into success,
 * and cancelled/interrupted attempts never replace their formal output.
 */
export function decideAdoptedTerminal(currentState: RunState, result: BackendResult): AdoptedTerminalDecision {
  if (currentState === 'cancelled' || currentState === 'interrupted') {
    return { state: currentState, adoptResult: false };
  }
  if (result.error !== undefined) {
    const state = result.error === 'cancelled' ? 'cancelled' : result.error === 'interrupted' ? 'interrupted' : 'failed';
    return { state, adoptResult: true };
  }
  if (currentState === 'cancelling') return { state: 'cancelled', adoptResult: false };
  return { state: 'succeeded', adoptResult: true };
}

/** optional 观测绑定：畸形只丢弃，不把执行结果判失败。 */
function observationOf(value: unknown): BackendResult['observation'] | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.sessionPath !== 'string' || record.sessionPath.length === 0) return undefined;
  const coverage = record.coverage === 'session-only' ? 'session-only' : record.coverage === 'exact' ? 'exact' : undefined;
  if (coverage === undefined) return undefined;
  const anchor = (input: unknown): string | null | undefined => typeof input === 'string' || input === null ? input : undefined;
  const startAnchor = anchor(record.startAnchor);
  const endAnchor = anchor(record.endAnchor);
  return {
    sessionPath: record.sessionPath,
    coverage,
    ...(typeof record.nativeSessionId === 'string' ? { nativeSessionId: record.nativeSessionId } : {}),
    ...(startAnchor === undefined ? {} : { startAnchor }),
    ...(endAnchor === undefined ? {} : { endAnchor }),
    ...(typeof record.currentAnchor === 'string' ? { currentAnchor: record.currentAnchor } : {}),
    ...(record.genesis === true ? { genesis: true } : {}),
  };
}
