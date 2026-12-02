import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSddStatus, parseSddArgs } from '../../src/integration/sdd-command.ts';
import { runChain } from '../../src/integration/chain.ts';
import { SddStore } from '../../src/integration/sdd.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'r', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, endedAt: 2, usage: { completeness: 'complete' }, cleanup: 'confirmed', revision: 2,
};

test('parses and formats sdd CLI status', () => {
  assert.deepEqual(parseSddArgs('status delivery-1'), { deliveryId: 'delivery-1' });
  assert.throws(() => parseSddArgs('status'), /Usage/);
  assert.throws(() => parseSddArgs('run delivery-1'), /Usage/);
  const store = new SddStore('/tmp/sdd-cli', 'delivery-1');
  const lines = formatSddStatus(store, [{ nodeId: 'n', deliveryId: 'delivery-1', role: 'reviewer', schemaSha256: 'a'.repeat(64), correlation: 'c', runId: 'r', attemptId: 'a', state: 'succeeded', verdict: 'pass', recordedAt: 1 }]);
  assert.equal(lines[0], 'delivery: delivery-1');
  assert.match(lines.join('\n'), /reviewer\s+succeeded\s+c verdict=pass/);
});

test('chain runs fixed steps and stops after a failure', async () => {
  const calls: string[] = [];
  const coordinator = {
    async execute(input: { correlation: string; task: string }) {
      calls.push(input.correlation);
      return { run: { ...run, state: input.task === 'fail' ? 'failed' : 'succeeded' }, node: { correlation: input.correlation } };
    },
  };
  const results = await runChain(coordinator as never, [
    { nodeId: 'one', role: 'worker', agentId: 'worker', task: 'ok' },
    { nodeId: 'two', role: 'reviewer', agentId: 'reviewer', task: 'fail' },
    { nodeId: 'three', role: 'reviewer', agentId: 'reviewer', task: 'ok' },
  ], { cwd: '/tmp', mode: 'background', correlationPrefix: 'chain' });
  assert.deepEqual(calls, ['chain:one', 'chain:two']);
  assert.equal(results.length, 2);
});
