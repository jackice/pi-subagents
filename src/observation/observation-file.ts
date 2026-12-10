import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { ObservationBinding } from '../runtime/subagent-service.ts';

/** 事件可能只带最新 current leaf；已确认的 start/end 不能被后续部分快照抹掉。 */
export function mergeObservationBinding(
  base: ObservationBinding | undefined,
  patch: ObservationBinding,
): ObservationBinding {
  const startAnchor = patch.startAnchor !== undefined ? patch.startAnchor : base?.startAnchor;
  const endAnchor = patch.endAnchor !== undefined ? patch.endAnchor : base?.endAnchor;
  const nativeSessionId = patch.nativeSessionId ?? base?.nativeSessionId;
  // 终态 endAnchor 确认后，旧的 currentAnchor 不再代表最新提交，不能覆盖 end。
  const currentAnchor = patch.endAnchor !== undefined ? undefined : (patch.currentAnchor ?? base?.currentAnchor);
  return {
    sessionPath: patch.sessionPath,
    ...(nativeSessionId === undefined ? {} : { nativeSessionId }),
    ...(startAnchor === undefined ? {} : { startAnchor }),
    ...(base?.genesis === true || patch.genesis === true ? { genesis: true } : {}),
    ...(endAnchor === undefined ? {} : { endAnchor }),
    ...(currentAnchor === undefined ? {} : { currentAnchor }),
    coverage: patch.coverage,
  };
}

/**
 * 读取 detached runner 的可选 observation 快照。
 * 只接受与 run/attempt/nonce 匹配、位于受信 session 根内且字段合法的绑定；
 * 任何异常都返回 undefined，不把文件内容直接 cast 成可信绑定。
 */
export function readObservationFile(
  agentDir: string,
  ref: { runId: string; attemptId: string },
  nonce?: string,
): ObservationBinding | undefined {
  const file = path.join(agentDir, 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId, 'observation.json');
  let parsed: unknown;
  try {
    if (lstatSync(file).isSymbolicLink()) return undefined;
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.runId !== ref.runId || record.attemptId !== ref.attemptId) return undefined;
  if (nonce !== undefined && record.nonce !== nonce) return undefined;
  if (typeof record.sessionPath !== 'string' || record.sessionPath.length === 0) return undefined;
  if (typeof record.nativeSessionId !== 'string' || record.nativeSessionId.length === 0) return undefined;
  if (record.coverage !== 'exact' && record.coverage !== 'session-only') return undefined;
  const startAnchor = record.startAnchor;
  if (startAnchor !== undefined && startAnchor !== null && typeof startAnchor !== 'string') return undefined;
  if (startAnchor === null && record.genesis !== true) return undefined;
  const endAnchor = record.endAnchor;
  if (endAnchor !== undefined && endAnchor !== null && typeof endAnchor !== 'string') return undefined;
  const currentAnchor = record.currentAnchor;
  if (currentAnchor !== undefined && typeof currentAnchor !== 'string') return undefined;
  const sessionsRoot = path.join(agentDir, 'subagents', 'sessions');
  let canonical: string;
  let root: string;
  try {
    canonical = realpathSync(record.sessionPath);
    root = realpathSync(sessionsRoot);
  } catch {
    return undefined;
  }
  const relative = path.relative(root, canonical);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.length === 0) return undefined;
  return {
    sessionPath: canonical,
    nativeSessionId: record.nativeSessionId,
    coverage: record.coverage,
    ...(startAnchor === undefined ? {} : { startAnchor }),
    ...(record.genesis === true ? { genesis: true } : {}),
    ...(endAnchor === undefined ? {} : { endAnchor }),
    ...(currentAnchor === undefined ? {} : { currentAnchor }),
  };
}
