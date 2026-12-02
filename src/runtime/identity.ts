import { createHash } from 'node:crypto';

/**
 * 任务委派的稳定身份。命名空间与派生规则在计划 §2.2.4 冻结：
 * namespace `c8a4f0e2-ec11-5c95-bc86-1f89f3cd929a`，name 为 canonical JSON 数组。
 * 不得用随机 UUID 代替幂等身份。
 */
export const TASK_NAMESPACE = 'c8a4f0e2-ec11-5c95-bc86-1f89f3cd929a';

const BATCH_DOMAIN = 'pi-subagents/batch/v1';
const REQUEST_DOMAIN = 'pi-subagents/request/v1';
const CONTROL_DOMAIN = 'pi-subagents/control/v1';
const API_BATCH_DOMAIN = 'pi-subagents/api-batch/v1';

/** 分支根节点的显式哨兵；不要用空串或 null 参与编码。 */
export const ROOT_ANCHOR = 'root';

export type DelegationAction = 'run' | 'resume' | 'follow_up';
export type ControlAction = 'cancel' | 'steer';

export interface TaskOrigin {
  ownerSessionId: string;
  /** assistant entry 的 parentId；根为 ROOT_ANCHOR */
  originBranchId: string;
  /** 实际持久化 assistant entry 的 id */
  parentAssistantEntryId: string;
  toolCallId: string;
}

export function deriveDelegationId(origin: TaskOrigin, action: DelegationAction): string {
  return uuidV5(TASK_NAMESPACE, canonicalJson([
    BATCH_DOMAIN,
    origin.ownerSessionId,
    origin.originBranchId,
    origin.parentAssistantEntryId,
    origin.toolCallId,
    action,
    -1,
  ]));
}

/** 整批 requestId（itemIndex=-1）与成员 request key（0..n-1）。 */
export function deriveRequestId(origin: TaskOrigin, action: DelegationAction, itemIndex: number): string {
  return uuidV5(TASK_NAMESPACE, canonicalJson([
    REQUEST_DOMAIN,
    origin.ownerSessionId,
    origin.originBranchId,
    origin.parentAssistantEntryId,
    origin.toolCallId,
    action,
    itemIndex,
  ]));
}

/** 可信 Facade 的稳定 envelope id 作为 requestId 派生的批次身份。 */
export function deriveApiDelegationId(sessionId: string, requestId: string): string {
  return uuidV5(TASK_NAMESPACE, canonicalJson([API_BATCH_DOMAIN, sessionId, requestId]));
}

export function deriveControlId(origin: TaskOrigin, action: ControlAction, ref: { runId: string; attemptId: string }): string {
  return uuidV5(TASK_NAMESPACE, canonicalJson([
    CONTROL_DOMAIN,
    origin.ownerSessionId,
    origin.originBranchId,
    origin.parentAssistantEntryId,
    origin.toolCallId,
    action,
    ref.runId,
    ref.attemptId,
  ]));
}

/** RFC 4122 v5（SHA-1）UUID；name 先经调用方 canonical 化。 */
export function uuidV5(namespace: string, name: string): string {
  const namespaceBytes = parseUuid(namespace);
  const hash = createHash('sha1').update(Buffer.concat([namespaceBytes, Buffer.from(name, 'utf8')])).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function parseUuid(uuid: string): Buffer {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/u.test(hex)) throw new Error(`invalid uuid: ${uuid}`);
  return Buffer.from(hex, 'hex');
}

/**
 * RFC 8785 的确定性 JSON 子集：对象键按 UTF-16 码元排序、无多余空白、
 * 拒绝非有限数/undefined/函数/symbol/循环。数组顺序保持原样（顺序即语义）。
 */
export function canonicalJson(value: unknown): string {
  return writeCanonical(value, new Set<unknown>());
}

function writeCanonical(value: unknown, stack: Set<unknown>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
      return JSON.stringify(value) as string;
    case 'string':
      return JSON.stringify(value) as string;
    case 'object': {
      if (stack.has(value)) throw new Error('canonicalJson: circular reference');
      stack.add(value);
      try {
        if (Array.isArray(value)) {
          return `[${value.map((item) => writeCanonical(item, stack)).join(',')}]`;
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
        const parts: string[] = [];
        for (const key of keys) {
          parts.push(`${JSON.stringify(key)}:${writeCanonical(record[key], stack)}`);
        }
        return `{${parts.join(',')}}`;
      } finally {
        stack.delete(value);
      }
    }
    default:
      throw new Error(`canonicalJson: unsupported value type ${typeof value}`);
  }
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 请求摘要：canonical JSON 的 SHA-256。首次解析出的动态配置另存 resolvedDigest。 */
export function digestOf(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
