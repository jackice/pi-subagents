import assert from 'node:assert/strict';
import test from 'node:test';
import { showDashboard } from '../../src/ui/dashboard.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const base: AgentRun = {
  runId: '12345678-abcd', attemptId: 'a', agentId: 'worker', task: 'task', mode: 'foreground', state: 'succeeded',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 1, endedAt: 2000,
  usage: { completeness: 'partial' }, cleanup: 'confirmed', revision: 1, output: 'done',
};

test('dashboard renders two panes and navigates runs/details', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const runs = [base, { ...base, runId: '87654321', agentId: 'planner', state: 'failed', error: 'bad' }];
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 14 } }, { bold: (text: string) => text, fg: (_c: string, text: string) => text }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Dashboard', () => runs);
  const first = component?.render(100).join('\n') ?? '';
  assert.match(first, /Dashboard/);
  assert.match(first, /focus=runs/);
  assert.match(first, /worker/);
  assert.match(first, /runId: 12345678-abcd/);
  component?.handleInput?.('\x1b[B');
  const second = component?.render(100).join('\n') ?? '';
  assert.match(second, /planner/);
  assert.match(second, /state: failed/);
  component?.handleInput?.('\t');
  component?.handleInput?.('/');
  for (const char of 'planner') component?.handleInput?.(char);
  component?.handleInput?.('\r');
  const filtered = component?.render(100).join('\n') ?? '';
  assert.match(filtered, /filter=planner/);
  component?.dispose?.();
});

test('dashboard handles empty runs', async () => {
  let component: { render(width: number): readonly string[]; dispose?(): void } | undefined;
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 10 } }, undefined, undefined, () => undefined);
      return 'closed';
    },
  }, 'Empty', () => []);
  assert.match(component?.render(80).join('\n') ?? '', /No runs/);
  component?.dispose?.();
});
