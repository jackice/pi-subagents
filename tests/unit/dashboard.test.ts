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
  }, 'Dashboard', () => runs as never);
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

test('dashboard confirms cancel and sends steer', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const cancelled: string[] = [];
  const steered: Array<{ runId: string; message: string }> = [];
  const running = { ...base, state: 'running' as const, endedAt: undefined, output: undefined };
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 16 } }, undefined, undefined, () => undefined);
      return 'closed';
    },
  }, 'Actions', () => [running], {
    onCancel: async (runId) => { cancelled.push(runId); return 'cancelled'; },
    onSteer: async (runId, message) => { steered.push({ runId, message }); return 'steered'; },
  });
  component?.handleInput?.('c');
  assert.match(component?.render(100).join('\n') ?? '', /y confirm/);
  component?.handleInput?.('y');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(cancelled, [running.runId]);
  assert.match(component?.render(100).join('\n') ?? '', /cancel: cancelled/);

  component?.handleInput?.('s');
  for (const char of 'hurry') component?.handleInput?.(char);
  component?.handleInput?.('\r');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steered, [{ runId: running.runId, message: 'hurry' }]);
  assert.match(component?.render(100).join('\n') ?? '', /steer: steered/);
  component?.dispose?.();
});

test('dashboard applies configured colors and sort', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const runs = [base, { ...base, runId: 'aaaaaaaa', agentId: 'runner', state: 'running' as const, endedAt: undefined }];
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 14 } }, {
        bold: (text: string) => text,
        fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
      }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Colors', () => runs, {}, { sort: 'state', colors: { succeeded: 'accent', running: 'accent' } });
  const first = component?.render(100).join('\n') ?? '';
  assert.match(first, /o sort \(state\)/);
  assert.ok(first.indexOf('runner') < first.indexOf('worker'));
  assert.match(first, /<accent>/);
  assert.match(first, /<accent>/);
  component?.handleInput?.('o');
  const second = component?.render(100).join('\n') ?? '';
  assert.match(second, /o sort \(time\)/);
  assert.ok(second.indexOf('worker') < second.indexOf('runner'));
  component?.dispose?.();
});

test('dashboard falls back to a single pane on narrow terminals', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 20 } }, { bold: (text: string) => text, fg: (_c: string, text: string) => text }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Narrow', () => [base]);
  const list = component?.render(20) ?? [];
  assert.ok(list.every((line) => line.length <= 20));
  assert.match(list.join('\n'), /worker/);
  component?.handleInput?.('\t');
  const details = component?.render(20).join('\n') ?? '';
  assert.match(details, /state: succeeded/);
  assert.ok(!details.includes(' │ '));
  component?.dispose?.();
});

test('dashboard never exceeds extreme narrow widths', async () => {
  let component: { render(width: number): readonly string[]; dispose?(): void } | undefined;
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 20 } }, { bold: (text: string) => text, fg: (_c: string, text: string) => text }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Narrow', () => [base]);
  for (const width of [0, 1, 2, 10]) {
    for (const line of component?.render(width) ?? []) {
      assert.ok(line.length <= width, `width ${width} line ${JSON.stringify(line)}`);
    }
  }
  component?.dispose?.();
});
