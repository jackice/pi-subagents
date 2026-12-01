import { Type } from 'typebox';
import type { RunMode } from '../runtime/subagent-service.ts';

export const ACTION_VALUES = [
  'list', 'run', 'status', 'wait', 'cancel', 'steer', 'resume', 'follow_up', 'reuse', 'parallel',
] as const;

const ACTION = Type.Union(ACTION_VALUES.map((value) => Type.Literal(value)));

export const schema = Type.Object({
  action: ACTION,
  agent: Type.Optional(Type.String()),
  task: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Union([Type.Literal('foreground'), Type.Literal('background')])),
  runId: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
  outputSchema: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  tasks: Type.Optional(Type.Array(Type.Object({
    agent: Type.String(),
    task: Type.String(),
    outputSchema: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  }))),
});

export type Params = {
  action: typeof ACTION_VALUES[number];
  agent?: string;
  task?: string;
  mode?: RunMode;
  runId?: string;
  message?: string;
  outputSchema?: Record<string, unknown>;
  tasks?: Array<{ agent: string; task: string; outputSchema?: Record<string, unknown> }>;
};
