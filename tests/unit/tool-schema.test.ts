import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { ACTION_VALUES, schema, type Params } from '../../src/integration/tool-schema.ts';

const FROZEN_ACTIONS = ['cancel', 'follow_up', 'list', 'parallel', 'resume', 'reuse', 'run', 'status', 'steer', 'wait'] as const;
const FROZEN_PROPERTIES = ['action', 'agent', 'message', 'mode', 'outputSchema', 'runId', 'task', 'tasks'];

test('the action and property sets match the frozen contract', () => {
  assert.deepEqual([...ACTION_VALUES].sort(), [...FROZEN_ACTIONS].sort());
  assert.deepEqual(Object.keys(schema.properties).sort(), FROZEN_PROPERTIES.sort());
});

test('the single tool schema accepts every declared action', () => {
  assert.equal(new Set(ACTION_VALUES).size, ACTION_VALUES.length);
  for (const action of ACTION_VALUES) {
    assert.equal(Value.Check(schema, { action }), true, action);
  }
});

test('the tool schema rejects an undeclared action', () => {
  assert.equal(Value.Check(schema, { action: 'workflow' }), false);
});

test('the Params type is derived from the declared action set', () => {
  const value: Params = { action: 'parallel', tasks: [{ agent: 'scout', task: 'inspect' }] };
  assert.equal(value.action, 'parallel');
});
