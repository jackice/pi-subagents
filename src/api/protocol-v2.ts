/**
 * pi-subagents v2 纯协议（H1-01）。
 *
 * 约束：本模块不得 import 任何运行时/Node 内建模块，也不得有顶层副作用；
 * 它是 Runtime 与 Workflow 之间唯一的协议来源。
 */

export const PROTOCOL_VERSION = 2 as const;

export const LIMITS = Object.freeze({
  messageBytes: 256 * 1024,
  promptBytes: 64 * 1024,
  goalBytes: 1024,
  nameBytes: 80,
  agentBytes: 64,
  batchMin: 1,
  batchMax: 4,
  artifactInputMax: 16,
  artifactIdBytes: 128,
});

export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'PAYLOAD_TOO_LARGE'
  | 'STALE_EPOCH'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNAVAILABLE'
  | 'UNKNOWN';

export type RetryClass = 'read' | 'reconcile' | 'never';

const RETRY_BY_CODE: Readonly<Record<ErrorCode, RetryClass>> = Object.freeze({
  INVALID_REQUEST: 'never',
  PAYLOAD_TOO_LARGE: 'never',
  STALE_EPOCH: 'reconcile',
  FORBIDDEN: 'never',
  NOT_FOUND: 'read',
  CONFLICT: 'never',
  UNAVAILABLE: 'read',
  UNKNOWN: 'reconcile',
});

/** 未知错误码按最保守的 reconcile 处理，不能当成 never/read。 */
export function classifyError(code: string): RetryClass {
  return RETRY_BY_CODE[code as ErrorCode] ?? 'reconcile';
}

export class ProtocolError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface Envelope {
  readonly v: 2;
  readonly callId: string;
  readonly epoch: string;
  readonly ownerRef?: string;
  readonly controllerToken?: string;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface Reply {
  readonly v: 2;
  readonly callId: string;
  readonly epoch: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: ErrorCode; readonly message: string };
}

export type AttemptRef = { readonly runId: string; readonly attemptId: string };
export type WorkspaceRef = { readonly workspaceId: string; readonly generation: number };
export type Access = 'read' | 'write';
export type Mode = 'foreground' | 'background';

export interface ArtifactRef {
  readonly id: string;
  readonly digest: string;
}

export interface SkillManifestEntry {
  readonly id: string;
  readonly source: 'global' | 'project';
  readonly digest: string;
  readonly optional: boolean;
}

export interface AgentBinding {
  readonly agentId: string;
  readonly source: string;
  readonly agentDigest: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly effectiveToolCapabilities: {
    readonly tools: readonly string[];
    readonly write: boolean;
  };
  readonly requiredSkillManifest: readonly SkillManifestEntry[];
  readonly allowedOptionalSkillManifest: readonly SkillManifestEntry[];
  readonly resourceManifestDigest: string;
  readonly skillDiagnostics?: readonly string[];
}

export interface DelegateTask {
  readonly agent: string;
  readonly task: string;
  readonly name?: string;
  readonly access: Access;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly inputs?: readonly ArtifactRef[];
  readonly expectedAgentDigest?: string;
}

export interface DelegateRequest {
  readonly operationId: string;
  readonly goal: string;
  readonly mode: Mode;
  readonly workspace?: WorkspaceRef;
  readonly tasks: readonly DelegateTask[];
}

export interface ReceiptMember {
  readonly index: number;
  readonly ref: AttemptRef;
}

export interface Receipt {
  readonly operationId: string;
  readonly delegationId: string;
  readonly requestDigest: string;
  readonly members: readonly ReceiptMember[];
}

export type AttemptState = 'queued' | 'starting' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type Availability = 'known' | 'unknown';
export type CleanupState = 'pending' | 'confirmed' | 'unknown';

export interface AttemptView {
  readonly ref: AttemptRef;
  readonly state: AttemptState;
  readonly availability: Availability;
  readonly cleanup: CleanupState;
  readonly structured?: unknown;
  readonly output?: { readonly ref: string; readonly digest: string };
  readonly schemaDigest?: string;
  readonly agentDigest: string;
  readonly workspace?: WorkspaceRef;
  readonly usage?: unknown;
}

export interface Hello {
  readonly v: 2;
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly limits: Readonly<Record<string, number>>;
}

/** H1 只宣告已实现/已冻结的能力；managed workspace 在 H3 才打开。 */
export const H1_CAPABILITIES = Object.freeze({
  exactAttempt: true,
  durableReceipt: true,
  genericSchema: true,
  ownerFence: true,
  readOnlyArtifactInput: true,
  managedWorkspace: false,
  managedArtifactInput: false,
});

const ENVELOPE_KEYS: Readonly<Record<string, true>> = { v: true, callId: true, epoch: true, ownerRef: true, controllerToken: true, method: true, params: true };
const REQUEST_KEYS: Readonly<Record<string, true>> = { operationId: true, goal: true, mode: true, workspace: true, tasks: true };
const TASK_KEYS: Readonly<Record<string, true>> = { agent: true, task: true, name: true, access: true, outputSchema: true, inputs: true, expectedAgentDigest: true };
const WORKSPACE_KEYS: Readonly<Record<string, true>> = { workspaceId: true, generation: true };
const RECEIPT_KEYS: Readonly<Record<string, true>> = { operationId: true, delegationId: true, requestDigest: true, members: true };
const MEMBER_KEYS: Readonly<Record<string, true>> = { index: true, ref: true };
const REF_KEYS: Readonly<Record<string, true>> = { runId: true, attemptId: true };
const ARTIFACT_KEYS: Readonly<Record<string, true>> = { id: true, digest: true };
const SKILL_MANIFEST_KEYS: Readonly<Record<string, true>> = { id: true, source: true, digest: true, optional: true };
const VIEW_KEYS: Readonly<Record<string, true>> = { ref: true, state: true, availability: true, cleanup: true, structured: true, output: true, schemaDigest: true, agentDigest: true, workspace: true, usage: true };
const ATTEMPT_STATES: Readonly<Record<string, true>> = { queued: true, starting: true, running: true, succeeded: true, failed: true, cancelled: true, interrupted: true };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).length;
}

function invalid(message: string): never {
  throw new ProtocolError('INVALID_REQUEST', message);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function strictKeys(value: Record<string, unknown>, allowed: Readonly<Record<string, true>>, what: string): void {
  for (const key of Object.keys(value)) if (allowed[key] !== true) invalid(`${what} has unknown field ${key}`);
}

function text(value: unknown, what: string, maxBytes: number, allowEmpty = false): string {
  if (typeof value !== 'string') invalid(`${what} must be a string`);
  if (!allowEmpty && value.length === 0) invalid(`${what} must not be empty`);
  if (byteLength(value) > maxBytes) invalid(`${what} exceeds ${maxBytes} bytes`);
  return value;
}

function uuid(value: unknown, what: string): string {
  const textValue = text(value, what, 128);
  if (!UUID.test(textValue)) invalid(`${what} must be a canonical UUID`);
  return textValue;
}

function sha(value: unknown, what: string): string {
  const textValue = text(value, what, 64);
  if (!SHA256.test(textValue)) invalid(`${what} must be a sha256 hex digest`);
  return textValue;
}

function jsonObject(value: unknown, what: string): Readonly<Record<string, unknown>> {
  const object = record(value, what);
  try {
    canonicalJson(value);
  } catch (error) {
    if (error instanceof ProtocolError) invalid(`${what} must be finite JSON: ${error.message}`);
    throw error;
  }
  return object;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** 唯一 canonical 摘要输入：键排序、拒绝非有限数/undefined/函数/循环。 */
export function canonicalJson(value: unknown, seen = new Set<object>()): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value as number)) invalid('canonical JSON rejects non-finite numbers');
    return JSON.stringify(value);
  }
  if (type === 'bigint' || type === 'function' || type === 'symbol' || type === 'undefined') invalid(`canonical JSON rejects ${type}`);
  if (Array.isArray(value)) {
    if (seen.has(value)) invalid('canonical JSON rejects cycles');
    seen.add(value);
    const parts = value.map((item) => canonicalJson(item, seen));
    seen.delete(value);
    return `[${parts.join(',')}]`;
  }
  const object = value as Record<string, unknown>;
  if (seen.has(object)) invalid('canonical JSON rejects cycles');
  seen.add(object);
  const parts = Object.keys(object).sort().map((key) => {
    if (object[key] === undefined) invalid(`canonical JSON rejects undefined field ${key}`);
    return `${JSON.stringify(key)}:${canonicalJson(object[key], seen)}`;
  });
  seen.delete(object);
  return `{${parts.join(',')}}`;
}

export function canonicalRequestDigestSource(value: unknown): string {
  return canonicalJson(value);
}

export function parseEnvelope(input: unknown): Envelope {
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    invalid('envelope must be JSON-serializable');
  }
  if (byteLength(serialized) > LIMITS.messageBytes) {
    throw new ProtocolError('PAYLOAD_TOO_LARGE', `envelope exceeds ${LIMITS.messageBytes} bytes`);
  }
  const value = record(input, 'envelope');
  strictKeys(value, ENVELOPE_KEYS, 'envelope');
  if (value.v !== PROTOCOL_VERSION) invalid('envelope.v must be 2');
  const callId = text(value.callId, 'callId', 128);
  const epoch = text(value.epoch, 'epoch', 128);
  const method = text(value.method, 'method', 64);
  const params = record(value.params, 'params');
  const ownerRef = value.ownerRef === undefined ? undefined : text(value.ownerRef, 'ownerRef', 128);
  const controllerToken = value.controllerToken === undefined ? undefined : text(value.controllerToken, 'controllerToken', 256);
  return deepFreeze({
    v: PROTOCOL_VERSION,
    callId,
    epoch,
    method,
    params,
    ...(ownerRef === undefined ? {} : { ownerRef }),
    ...(controllerToken === undefined ? {} : { controllerToken }),
  });
}

export function replyEnvelope(callId: string, epoch: string, ok: boolean, payload: { result?: unknown; error?: { code: ErrorCode; message: string } }): Reply {
  return deepFreeze({
    v: PROTOCOL_VERSION,
    callId,
    epoch,
    ok,
    ...(payload.result === undefined ? {} : { result: payload.result }),
    ...(payload.error === undefined ? {} : { error: payload.error }),
  });
}

function parseRef(value: unknown, what: string): AttemptRef {
  const object = record(value, what);
  strictKeys(object, REF_KEYS, what);
  return deepFreeze({ runId: text(object.runId, `${what}.runId`, 128), attemptId: text(object.attemptId, `${what}.attemptId`, 128) });
}

function parseWorkspace(value: unknown, what: string): WorkspaceRef {
  const object = record(value, what);
  strictKeys(object, WORKSPACE_KEYS, what);
  const workspaceId = text(object.workspaceId, `${what}.workspaceId`, 128);
  if (typeof object.generation !== 'number' || !Number.isInteger(object.generation) || object.generation < 0) invalid(`${what}.generation must be a non-negative integer`);
  return deepFreeze({ workspaceId, generation: object.generation });
}

function parseSkillManifest(value: unknown, what: string): SkillManifestEntry[] {
  if (!Array.isArray(value)) invalid(`${what} must be an array`);
  return value.map((item, index) => {
    const object = record(item, `${what}[${index}]`);
    strictKeys(object, SKILL_MANIFEST_KEYS, `${what}[${index}]`);
    const id = text(object.id, `${what}[${index}].id`, 64);
    if (!/^[a-z0-9-]{1,64}$/u.test(id)) invalid(`${what}[${index}].id must match [a-z0-9-]{1,64}`);
    if (object.source !== 'global' && object.source !== 'project') invalid(`${what}[${index}].source must be global or project`);
    if (typeof object.optional !== 'boolean') invalid(`${what}[${index}].optional must be boolean`);
    return { id, source: object.source, digest: sha(object.digest, `${what}[${index}].digest`), optional: object.optional };
  });
}

export function parseAgentBinding(input: unknown): AgentBinding {
  const object = record(input, 'AgentBinding');
  strictKeys(object, { agentId: true, source: true, agentDigest: true, model: true, thinking: true, effectiveToolCapabilities: true, requiredSkillManifest: true, allowedOptionalSkillManifest: true, resourceManifestDigest: true, skillDiagnostics: true }, 'AgentBinding');
  const agentId = text(object.agentId, 'AgentBinding.agentId', LIMITS.agentBytes);
  if (!/^[a-z][a-z0-9-]{0,63}$/u.test(agentId)) invalid('AgentBinding.agentId is invalid');
  const source = text(object.source, 'AgentBinding.source', 1024);
  const agentDigest = sha(object.agentDigest, 'AgentBinding.agentDigest');
  if (object.model !== null && typeof object.model !== 'string') invalid('AgentBinding.model must be string or null');
  if (object.thinking !== null && typeof object.thinking !== 'string') invalid('AgentBinding.thinking must be string or null');
  const capabilities = record(object.effectiveToolCapabilities, 'AgentBinding.effectiveToolCapabilities');
  strictKeys(capabilities, { tools: true, write: true }, 'AgentBinding.effectiveToolCapabilities');
  if (!Array.isArray(capabilities.tools) || capabilities.tools.some((tool) => typeof tool !== 'string')) invalid('AgentBinding.effectiveToolCapabilities.tools must be a string array');
  if (typeof capabilities.write !== 'boolean') invalid('AgentBinding.effectiveToolCapabilities.write must be boolean');
  const required = parseSkillManifest(object.requiredSkillManifest, 'AgentBinding.requiredSkillManifest');
  const optional = parseSkillManifest(object.allowedOptionalSkillManifest, 'AgentBinding.allowedOptionalSkillManifest');
  if (required.some((entry) => entry.optional) || optional.some((entry) => !entry.optional)) invalid('AgentBinding skill manifests mix required and optional entries');
  let skillDiagnostics: readonly string[] | undefined;
  if (object.skillDiagnostics !== undefined) {
    if (!Array.isArray(object.skillDiagnostics) || object.skillDiagnostics.some((entry) => typeof entry !== 'string' || entry.length === 0 || entry.length > 512)) {
      invalid('AgentBinding.skillDiagnostics must be an array of non-empty strings');
    }
    skillDiagnostics = object.skillDiagnostics as string[];
  }
  return deepFreeze({
    agentId,
    source,
    agentDigest,
    model: object.model,
    thinking: object.thinking,
    effectiveToolCapabilities: { tools: [...capabilities.tools], write: capabilities.write },
    requiredSkillManifest: required,
    allowedOptionalSkillManifest: optional,
    resourceManifestDigest: sha(object.resourceManifestDigest, 'AgentBinding.resourceManifestDigest'),
    ...(skillDiagnostics === undefined ? {} : { skillDiagnostics }),
  });
}

function parseArtifact(value: unknown, what: string): ArtifactRef {
  const object = record(value, what);
  strictKeys(object, ARTIFACT_KEYS, what);
  return deepFreeze({ id: text(object.id, `${what}.id`, LIMITS.artifactIdBytes), digest: sha(object.digest, `${what}.digest`) });
}

export function parseDelegateRequest(input: unknown): DelegateRequest {
  const value = record(input, 'DelegateRequest');
  strictKeys(value, REQUEST_KEYS, 'DelegateRequest');
  const operationId = uuid(value.operationId, 'operationId');
  const goal = text(value.goal, 'goal', LIMITS.goalBytes);
  if (value.mode !== 'foreground' && value.mode !== 'background') invalid('mode must be foreground or background');
  const workspace = value.workspace === undefined ? undefined : parseWorkspace(value.workspace, 'workspace');
  if (!Array.isArray(value.tasks)) invalid('tasks must be an array');
  if (value.tasks.length < LIMITS.batchMin || value.tasks.length > LIMITS.batchMax) invalid(`tasks must contain ${LIMITS.batchMin}..${LIMITS.batchMax} members`);
  const tasks: DelegateTask[] = value.tasks.map((item, index): DelegateTask => {
    const what = `tasks[${index}]`;
    const object = record(item, what);
    strictKeys(object, TASK_KEYS, what);
    const agent = text(object.agent, `${what}.agent`, LIMITS.agentBytes);
    const task = text(object.task, `${what}.task`, LIMITS.promptBytes);
    const name = object.name === undefined ? undefined : text(object.name, `${what}.name`, LIMITS.nameBytes);
    if (object.access !== 'read' && object.access !== 'write') invalid(`${what}.access must be read or write`);
    const outputSchema = object.outputSchema === undefined ? undefined : jsonObject(object.outputSchema, `${what}.outputSchema`);
    let inputs: readonly ArtifactRef[] | undefined;
    if (object.inputs !== undefined) {
      if (!Array.isArray(object.inputs) || object.inputs.length > LIMITS.artifactInputMax) invalid(`${what}.inputs must be an array of at most ${LIMITS.artifactInputMax}`);
      inputs = object.inputs.map((artifact, artifactIndex) => parseArtifact(artifact, `${what}.inputs[${artifactIndex}]`));
    }
    const expectedAgentDigest = object.expectedAgentDigest === undefined ? undefined : sha(object.expectedAgentDigest, `${what}.expectedAgentDigest`);
    return {
      agent,
      task,
      access: object.access,
      ...(name === undefined ? {} : { name }),
      ...(outputSchema === undefined ? {} : { outputSchema }),
      ...(inputs === undefined ? {} : { inputs }),
      ...(expectedAgentDigest === undefined ? {} : { expectedAgentDigest }),
    };
  });
  const writers = tasks.filter((task) => task.access === 'write').length;
  if (writers > 1) throw new ProtocolError('CONFLICT', 'a delegation batch may contain at most one writer');
  return deepFreeze({
    operationId,
    goal,
    mode: value.mode,
    tasks,
    ...(workspace === undefined ? {} : { workspace }),
  });
}

export function parseReceipt(input: unknown): Receipt {
  const value = record(input, 'Receipt');
  strictKeys(value, RECEIPT_KEYS, 'Receipt');
  const operationId = uuid(value.operationId, 'operationId');
  const delegationId = text(value.delegationId, 'delegationId', 128);
  const requestDigest = sha(value.requestDigest, 'requestDigest');
  if (!Array.isArray(value.members) || value.members.length < 1 || value.members.length > LIMITS.batchMax) invalid('Receipt.members must contain 1..4 members');
  const members = value.members.map((item, position) => {
    const object = record(item, `members[${position}]`);
    strictKeys(object, MEMBER_KEYS, `members[${position}]`);
    if (typeof object.index !== 'number' || !Number.isInteger(object.index) || object.index !== position) invalid('Receipt member indexes must be sequential from 0');
    return { index: object.index, ref: parseRef(object.ref, `members[${position}].ref`) };
  });
  return deepFreeze({ operationId, delegationId, requestDigest, members });
}

export function parseAttemptView(input: unknown): AttemptView {
  const value = record(input, 'AttemptView');
  strictKeys(value, VIEW_KEYS, 'AttemptView');
  const ref = parseRef(value.ref, 'AttemptView.ref');
  if (typeof value.state !== 'string' || ATTEMPT_STATES[value.state] !== true) invalid('AttemptView.state is invalid');
  if (value.availability !== 'known' && value.availability !== 'unknown') invalid('AttemptView.availability must be known or unknown');
  if (value.cleanup !== 'pending' && value.cleanup !== 'confirmed' && value.cleanup !== 'unknown') invalid('AttemptView.cleanup is invalid');
  const agentDigest = text(value.agentDigest, 'AttemptView.agentDigest', 128);
  const schemaDigest = value.schemaDigest === undefined ? undefined : text(value.schemaDigest, 'AttemptView.schemaDigest', 128);
  const workspace = value.workspace === undefined ? undefined : parseWorkspace(value.workspace, 'AttemptView.workspace');
  let output: { ref: string; digest: string } | undefined;
  if (value.output !== undefined) {
    const object = record(value.output, 'AttemptView.output');
    strictKeys(object, { ref: true, digest: true }, 'AttemptView.output');
    output = { ref: text(object.ref, 'AttemptView.output.ref', 256), digest: sha(object.digest, 'AttemptView.output.digest') };
  }
  return deepFreeze({
    ref,
    state: value.state as AttemptState,
    availability: value.availability,
    cleanup: value.cleanup,
    agentDigest,
    ...(schemaDigest === undefined ? {} : { schemaDigest }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(value.structured === undefined ? {} : { structured: value.structured }),
    ...(output === undefined ? {} : { output }),
    ...(value.usage === undefined ? {} : { usage: value.usage }),
  });
}

export function buildHello(): Hello {
  return deepFreeze({
    v: PROTOCOL_VERSION,
    capabilities: { ...H1_CAPABILITIES },
    limits: {
      messageBytes: LIMITS.messageBytes,
      promptBytes: LIMITS.promptBytes,
      goalBytes: LIMITS.goalBytes,
      nameBytes: LIMITS.nameBytes,
      batchMax: LIMITS.batchMax,
    },
  });
}
