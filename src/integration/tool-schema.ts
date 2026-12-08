import { Type } from 'typebox';
import type { RunMode } from '../runtime/subagent-service.ts';

/** 唯一模型工具 action 集合（计划 §2.2.2）。旧 `parallel` 合并进 `run`。 */
export const ACTION_VALUES = ['list', 'run', 'status', 'wait', 'cancel', 'steer', 'resume', 'follow_up'] as const;
export type TaskAction = typeof ACTION_VALUES[number];

export const MAX_BATCH = 4;
export const MAX_TASK_BYTES = 64 * 1024;
export const MAX_GOAL_BYTES = 1024;
export const MAX_NAME_BYTES = 80;
export const MAX_REQUEST_BYTES = 256 * 1024;
const SAFE_NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

const Action = Type.Union(ACTION_VALUES.map((value) => Type.Literal(value)));

export const taskItem = Type.Object({
  agent: Type.String(),
  task: Type.String(),
  name: Type.Optional(Type.String()),
  nodeId: Type.Optional(Type.String()),
}, { additionalProperties: false });

export const schema = Type.Object({
  action: Action,
  goal: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Union([Type.Literal('foreground'), Type.Literal('background')])),
  agent: Type.Optional(Type.String()),
  task: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
  runId: Type.Optional(Type.String()),
  attemptId: Type.Optional(Type.String()),
  delegationId: Type.Optional(Type.String()),
  deliveryId: Type.Optional(Type.String()),
  workspaceRef: Type.Optional(Type.Object({ workspaceId: Type.String(), generation: Type.Number() })),
  tasks: Type.Optional(Type.Array(taskItem, { minItems: 1, maxItems: MAX_BATCH })),
}, { additionalProperties: false });

export type Params = {
  action: TaskAction;
  goal?: string;
  mode?: RunMode;
  agent?: string;
  task?: string;
  message?: string;
  runId?: string;
  attemptId?: string;
  delegationId?: string;
  deliveryId?: string;
  workspaceRef?: { workspaceId: string; generation: number };
  tasks?: Array<{ agent: string; task: string; name?: string; nodeId?: string }>;
};

export interface TaskItem {
  agent: string;
  task: string;
  name?: string;
  nodeId?: string;
}

export type ValidatedTask =
  | { kind: 'list' }
  | { kind: 'run'; goal: string; mode: RunMode; deliveryId?: string; workspaceRef?: { workspaceId: string; generation: number }; items: TaskItem[] }
  | { kind: 'status'; delegationId?: string; ref?: { runId: string; attemptId: string } }
  | { kind: 'wait'; ref: { runId: string; attemptId: string } }
  | { kind: 'cancel'; ref: { runId: string; attemptId: string } }
  | { kind: 'steer'; ref: { runId: string; attemptId: string }; message: string }
  | { kind: 'resume'; ref: { runId: string; attemptId: string }; task: string; mode?: RunMode }
  | { kind: 'follow_up'; ref: { runId: string; attemptId: string }; task: string; mode?: RunMode };

export class TaskValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = 'INVALID_REQUEST') {
    super(message);
    this.name = 'TaskValidationError';
    this.code = code;
  }
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new TaskValidationError(`${field} is required`);
  return value;
}

function optionalString(value: unknown, field: string, limit: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) throw new TaskValidationError(`${field} must be a non-empty string`);
  if (bytes(value) > limit) throw new TaskValidationError(`${field} exceeds ${limit} bytes`);
  return value;
}

/**
 * 执行前必经的契约校验：按 action 精确允许/必需字段、字节上限、跨字段条件与嵌套项。
 * 宿主的 schema 校验只保证形态与枚举；这里保证业务前提，任何失败都不得启动执行。
 */
export function validateTaskParams(raw: Params): ValidatedTask {
  if (!ACTION_VALUES.includes(raw.action)) throw new TaskValidationError(`unsupported action: ${String(raw.action)}`);
  if (bytes(JSON.stringify(raw)) > MAX_REQUEST_BYTES) throw new TaskValidationError(`request exceeds ${MAX_REQUEST_BYTES} bytes`);
  switch (raw.action) {
    case 'list':
      rejectExtras(raw, ['action']);
      return { kind: 'list' };
    case 'run': {
      rejectExtras(raw, ['action', 'goal', 'mode', 'tasks', 'deliveryId', 'workspaceRef']);
      const goal = optionalString(raw.goal, 'goal', MAX_GOAL_BYTES);
      if (goal === undefined) throw new TaskValidationError('goal is required');
      if (raw.mode !== 'foreground' && raw.mode !== 'background') throw new TaskValidationError('mode must be foreground or background');
      if (raw.tasks === undefined || raw.tasks.length === 0) throw new TaskValidationError('tasks must contain 1..4 items');
      if (raw.tasks.length > MAX_BATCH) throw new TaskValidationError(`tasks exceeds ${MAX_BATCH} items`);
      const deliveryId = optionalString(raw.deliveryId, 'deliveryId', 128);
      if (deliveryId !== undefined && !SAFE_NODE_ID.test(deliveryId)) throw new TaskValidationError('deliveryId has an unsafe format');
      let workspaceRef: { workspaceId: string; generation: number } | undefined;
      if (raw.workspaceRef !== undefined) {
        const workspaceId = requireString(raw.workspaceRef.workspaceId, 'workspaceRef.workspaceId');
        if (!SAFE_NODE_ID.test(workspaceId)) throw new TaskValidationError('workspaceRef.workspaceId has an unsafe format');
        if (!Number.isInteger(raw.workspaceRef.generation) || raw.workspaceRef.generation < 1) throw new TaskValidationError('workspaceRef.generation must be a positive integer');
        if (deliveryId !== undefined) throw new TaskValidationError('workspaceRef cannot be combined with deliveryId');
        workspaceRef = { workspaceId, generation: raw.workspaceRef.generation };
      }
      const items: TaskItem[] = raw.tasks.map((item, index) => {
        const agent = requireString(item.agent, `tasks[${index}].agent`);
        const task = requireString(item.task, `tasks[${index}].task`);
        if (bytes(task) > MAX_TASK_BYTES) throw new TaskValidationError(`tasks[${index}].task exceeds ${MAX_TASK_BYTES} bytes`);
        const name = optionalString(item.name, `tasks[${index}].name`, MAX_NAME_BYTES);
        const nodeId = optionalString(item.nodeId, `tasks[${index}].nodeId`, 128);
        if (nodeId !== undefined && !SAFE_NODE_ID.test(nodeId)) throw new TaskValidationError(`tasks[${index}].nodeId has an unsafe format`);
        if (nodeId !== undefined && deliveryId === undefined) throw new TaskValidationError(`tasks[${index}].nodeId requires deliveryId`);
        return { agent, task, ...(name === undefined ? {} : { name }), ...(nodeId === undefined ? {} : { nodeId }) };
      });
      const totalTaskBytes = items.reduce((sum, item) => sum + bytes(item.task), 0);
      if (totalTaskBytes > MAX_REQUEST_BYTES) throw new TaskValidationError(`batch task text exceeds ${MAX_REQUEST_BYTES} bytes`);
      return { kind: 'run', goal, mode: raw.mode, ...(deliveryId === undefined ? {} : { deliveryId }), ...(workspaceRef === undefined ? {} : { workspaceRef }), items };
    }
    case 'status': {
      rejectExtras(raw, ['action', 'delegationId', 'runId', 'attemptId']);
      const delegationId = optionalString(raw.delegationId, 'delegationId', 128);
      const ref = optionalRef(raw);
      if (delegationId !== undefined && ref !== undefined) throw new TaskValidationError('delegationId and runId+attemptId are mutually exclusive');
      return { kind: 'status', ...(delegationId === undefined ? {} : { delegationId }), ...(ref === undefined ? {} : { ref }) };
    }
    case 'wait':
    case 'cancel': {
      rejectExtras(raw, ['action', 'runId', 'attemptId']);
      return { kind: raw.action, ref: requireRef(raw) };
    }
    case 'steer': {
      rejectExtras(raw, ['action', 'runId', 'attemptId', 'message']);
      const message = requireString(raw.message, 'message');
      if (bytes(message) > MAX_TASK_BYTES) throw new TaskValidationError(`message exceeds ${MAX_TASK_BYTES} bytes`);
      return { kind: 'steer', ref: requireRef(raw), message };
    }
    case 'resume':
    case 'follow_up': {
      rejectExtras(raw, ['action', 'runId', 'attemptId', 'task', 'mode']);
      const task = requireString(raw.task, 'task');
      if (bytes(task) > MAX_TASK_BYTES) throw new TaskValidationError(`task exceeds ${MAX_TASK_BYTES} bytes`);
      if (raw.mode !== undefined && raw.mode !== 'foreground' && raw.mode !== 'background') throw new TaskValidationError('mode must be foreground or background');
      return { kind: raw.action, ref: requireRef(raw), task, ...(raw.mode === undefined ? {} : { mode: raw.mode }) };
    }
    default:
      throw new TaskValidationError(`unsupported action: ${String(raw.action)}`);
  }
}

function rejectExtras(raw: Params, allowed: readonly string[]): void {
  const extras = Object.keys(raw).filter((key) => !allowed.includes(key) && (raw as Record<string, unknown>)[key] !== undefined);
  if (extras.length > 0) throw new TaskValidationError(`unexpected fields for ${raw.action}: ${extras.join(',')}`);
}

function requireRef(raw: Params): { runId: string; attemptId: string } {
  const runId = requireString(raw.runId, 'runId');
  const attemptId = requireString(raw.attemptId, 'attemptId');
  if (!SAFE_NODE_ID.test(runId)) throw new TaskValidationError('runId has an unsafe format');
  if (!SAFE_NODE_ID.test(attemptId)) throw new TaskValidationError('attemptId has an unsafe format');
  return { runId, attemptId };
}

function optionalRef(raw: Params): { runId: string; attemptId: string } | undefined {
  if (raw.runId === undefined && raw.attemptId === undefined) return undefined;
  return requireRef(raw);
}
