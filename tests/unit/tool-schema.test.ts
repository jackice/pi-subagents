import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { ACTION_VALUES, schema, type Params } from '../../src/integration/tool-schema.ts';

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
