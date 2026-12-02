import assert from 'node:assert/strict';
import test from 'node:test';
import { formatHistory, parseHistoryArgs, parseResumeArgs, parseRunId, parseSteer } from '../../src/integration/run-commands.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const base: AgentRun = {
  runId: '12345678-abcd', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1000, startedAt: 1000, endedAt: 4000,
  usage: { completeness: 'partial' }, cleanup: 'confirmed', revision: 1, output: 'done',
};

test('parses cancel and steer arguments', () => {
  assert.equal(parseRunId(' abc ', 'usage'), 'abc');
  assert.deepEqual(parseSteer('abc fix the test'), { runId: 'abc', message: 'fix the test' });
  assert.throws(() => parseRunId('', 'usage'), /usage/);
  assert.throws(() => parseSteer('abc'), /Usage/);
  assert.throws(() => parseSteer(' abc '), /Usage/);
});

test('formats terminal history newest-first as provided', () => {
  const lines = formatHistory([
    base,
    { ...base, runId: '99999999', state: 'running', output: undefined },
    { ...base, runId: 'aaaaaaaa', state: 'failed', output: undefined, error: 'x' },
  ]);
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', /12345678\s+worker\s+succeeded\s+3s/);
  assert.match(lines[1] ?? '', /aaaaaaaa\s+worker\s+failed/);
});

test('parses history pagination arguments', () => {
  assert.deepEqual(parseHistoryArgs(''), { limit: 20, offset: 0 });
  assert.deepEqual(parseHistoryArgs('5 2'), { limit: 5, offset: 2 });
  assert.throws(() => parseHistoryArgs('0'), /Usage/);
  assert.throws(() => parseHistoryArgs('5 -1'), /Usage/);
  assert.throws(() => parseHistoryArgs('5 2 1'), /Usage/);
});

test('formats history with an offset', () => {
  const lines = formatHistory([
    base,
    { ...base, runId: 'aaaaaaaa', state: 'failed', output: undefined },
    { ...base, runId: 'bbbbbbbb', state: 'cancelled', output: undefined },
  ], 1, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', /aaaaaaaa/);
});

test('parses resume arguments', () => {
  assert.deepEqual(parseResumeArgs('r1'), { runId: 'r1' });
  assert.deepEqual(parseResumeArgs('r1 do more'), { runId: 'r1', task: 'do more' });
  assert.throws(() => parseResumeArgs(''), /Usage/);
});
