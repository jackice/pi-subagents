import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { ACTION_VALUES, MAX_GOAL_BYTES, MAX_REQUEST_BYTES, schema, validateTaskParams, type Params } from '../../src/integration/tool-schema.ts';

const FROZEN_ACTIONS = ['cancel', 'follow_up', 'list', 'resume', 'run', 'status', 'steer', 'wait'] as const;
const FROZEN_PROPERTIES = ['action', 'agent', 'attemptId', 'delegationId', 'deliveryId', 'goal', 'message', 'mode', 'runId', 'task', 'tasks', 'workspaceRef'];

test('[T65] the action and property sets match the frozen contract', () => {
  assert.deepEqual([...ACTION_VALUES].sort(), [...FROZEN_ACTIONS].sort());
  assert.deepEqual(Object.keys(schema.properties).sort(), FROZEN_PROPERTIES.sort());
  assert.equal('parallel' in schema.properties, false);
});

test('[T65] the host schema accepts every declared action and rejects legacy ones', () => {
  assert.equal(new Set(ACTION_VALUES).size, ACTION_VALUES.length);
  for (const action of ACTION_VALUES) {
    assert.equal(Value.Check(schema, { action }), true, action);
  }
  assert.equal(Value.Check(schema, { action: 'parallel' }), false);
  assert.equal(Value.Check(schema, { action: 'workflow' }), false);
  assert.equal(Value.Check(schema, { action: 'run', mode: 'foreground', tasks: [], goal: 'g' }), false, 'empty batch must be rejected by schema');
  assert.equal(Value.Check(schema, { action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'a', task: 't', cwd: '/tmp' }] }), false, 'unknown nested fields must be rejected');
});

test('[T65] validateTaskParams asks for the exact fields per action', () => {
  assert.deepEqual(validateTaskParams({ action: 'list' }), { kind: 'list' });
  assert.throws(() => validateTaskParams({ action: 'run', mode: 'foreground', tasks: [{ agent: 'a', task: 't' }] }), /goal is required/);
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'g', tasks: [{ agent: 'a', task: 't' }] }), /mode must be/);
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'g', mode: 'foreground' }), /tasks must contain/);
  assert.throws(() => validateTaskParams({ action: 'wait', runId: 'r' }), /attemptId is required/);
  assert.throws(() => validateTaskParams({ action: 'cancel', runId: 'r', attemptId: 'a', message: 'x' }), /unexpected fields/);
  assert.throws(() => validateTaskParams({ action: 'steer', runId: 'r', attemptId: 'a' }), /message is required/);
  assert.throws(() => validateTaskParams({ action: 'status', delegationId: 'd', runId: 'r', attemptId: 'a' }), /mutually exclusive/);
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'a', task: 't', nodeId: 'n1' }] }), /nodeId requires deliveryId/);
});

test('[T65] validateTaskParams enforces byte and batch limits without truncating', () => {
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'x'.repeat(MAX_GOAL_BYTES + 1), mode: 'foreground', tasks: [{ agent: 'a', task: 't' }] }), /goal exceeds/);
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'g', mode: 'foreground', tasks: [1, 2, 3, 4, 5].map((index) => ({ agent: 'a', task: `t${index}` })) }), /exceeds 4 items/);
  const big = 'x'.repeat(MAX_REQUEST_BYTES);
  assert.throws(() => validateTaskParams({ action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'a', task: big }] }), /exceeds/);
  const ok = validateTaskParams({ action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'a', task: 't', name: 'N' }] });
  assert.deepEqual(ok.kind === 'run' ? ok.items : [], [{ agent: 'a', task: 't', name: 'N' }]);
});

test('[T65] the Params type is derived from the declared action set', () => {
  const value: Params = { action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'scout', task: 'inspect' }] };
  assert.equal(value.action, 'run');
  const legacy: Params = { action: 'status', runId: 'r', attemptId: 'a' };
  assert.equal(legacy.action, 'status');
});


test('[H6-03] workspaceRef is validated and cannot combine with legacy delivery', () => {
  const base = { action: 'run' as const, goal: 'g', mode: 'foreground' as const, tasks: [{ agent: 'a', task: 't' }] };
  const parsed = validateTaskParams({ ...base, workspaceRef: { workspaceId: 'ws-1', generation: 1 } });
  assert.equal(parsed.kind, 'run');
  assert.deepEqual(parsed.kind === 'run' ? parsed.workspaceRef : undefined, { workspaceId: 'ws-1', generation: 1 });
  assert.throws(() => validateTaskParams({ ...base, workspaceRef: { workspaceId: '../bad', generation: 1 } }), /unsafe format/);
  assert.throws(() => validateTaskParams({ ...base, workspaceRef: { workspaceId: 'ws-1', generation: 0 } }), /positive integer/);
  assert.throws(() => validateTaskParams({ ...base, deliveryId: 'd1', workspaceRef: { workspaceId: 'ws-1', generation: 1 } }), /cannot be combined/);
});
