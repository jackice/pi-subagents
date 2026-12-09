import assert from 'node:assert/strict';
import test from 'node:test';
import { showDashboard, type DashboardActions, type DashboardComponent, type DashboardControlIntent, type DashboardOptions } from '../../src/ui/dashboard.ts';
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
  assert.match(first, /Task/);
  assert.match(first, /Usage: partial/);
  component?.handleInput?.('\t');
  component?.handleInput?.('\x1b[6~');
  assert.match(component?.render(100).join('\n') ?? '', /runId: 12345678-abcd/);
  component?.handleInput?.('\t');
  component?.handleInput?.('\x1b[B');
  const second = component?.render(100).join('\n') ?? '';
  assert.match(second, /planner/);
  assert.match(second, /✗ failed/);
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

const alpha = { ...base, runId: 'alpha-run', attemptId: 'alpha-attempt', agentId: 'zulu', state: 'running' as const, endedAt: undefined };
const bravo = { ...alpha, runId: 'bravo-run', attemptId: 'bravo-attempt', agentId: 'abravo', queuedAt: 20 };
const alphaRef = { runId: alpha.runId, attemptId: alpha.attemptId };
type Groups = NonNullable<DashboardOptions['groups']>;

async function inDashboard(
  loadRuns: () => readonly AgentRun[],
  actions: DashboardActions,
  exercise: (component: DashboardComponent, counters: { renders: number; closes: number }) => void | Promise<void>,
  options?: DashboardOptions,
  terminalRows = 16,
): Promise<void> {
  await showDashboard({
    custom: async (factory) => {
      const counters = { renders: 0, closes: 0 };
      const component = factory({
        terminal: { rows: terminalRows },
        requestRender: () => { counters.renders += 1; },
      }, undefined, undefined, () => { counters.closes += 1; });
      try {
        await exercise(component, counters);
      } finally {
        component.dispose?.();
      }
      return 'closed';
    },
  }, 'Actions', loadRuns, actions, options);
}

function dashboardInput(component: DashboardComponent, ...keys: string[]): void {
  for (const key of keys) component.handleInput?.(key);
}

function text(component: DashboardComponent): string {
  return component.render(120).join('\n');
}

/** 双栏行是 `│左│右│`；只取左栏，避免详情中的 agent 名干扰列表断言。 */
function listText(component: { render(width: number): readonly string[] }): string {
  return component.render(120).map((line) => (line.startsWith('│') ? line.split('│')[1] ?? '' : '')).join('\n');
}

for (const kind of ['cancel', 'steer'] as const) {
  test(`[U01] ${kind} keeps the original attempt and command across a reordered refresh`, async () => {
    let runs = [alpha];
    const dispatches: Array<{ intent: DashboardControlIntent; message?: string }> = [];
    const actions: DashboardActions = {
      scopeToken: () => 'branch-1',
      onCancel: async (intent) => { dispatches.push({ intent }); return { state: 'accepted' }; },
      onSteer: async (intent, message) => { dispatches.push({ intent, message }); return { state: 'delivered' }; },
    };
    await inDashboard(() => runs, actions, async (component) => {
      dashboardInput(component, kind === 'cancel' ? 'c' : 's');
      const prompt = new RegExp(`${kind} alpha-run/${alpha.attemptId}`, 'i');
      assert.match(text(component), prompt);
      runs = [alpha, bravo]; // 状态相同，较新的尝试移到列表首位。
      const reordered = listText(component);
      assert.ok(reordered.indexOf(bravo.agentId) < reordered.indexOf(alpha.agentId));
      assert.match(text(component), prompt);
      dashboardInput(component, ...(kind === 'cancel' ? ['y'] : [' hurry ', '\r']));
      await Promise.resolve();
      assert.equal(dispatches.length, 1);
      const { intent, message } = dispatches[0]!;
      assert.deepEqual(intent.ref, alphaRef);
      assert.equal(intent.scopeToken, 'branch-1');
      assert.ok(intent.commandId);
      assert.equal(message, kind === 'steer' ? 'hurry' : undefined);
      assert.match(text(component), kind === 'cancel' ? /cancel: accepted/ : /steer: delivered/);
    }, { sort: 'state' });
  });
}

test('[U01] selection and detail scroll survive sorting and a filter that retains the attempt', async () => {
  const scrollable = { ...alpha, output: Array.from({ length: 40 }, (_, n) => `output line ${n}`).join('\n') };
  await inDashboard(() => [scrollable, bravo], {}, (component) => {
    const details = () => component.render(120).flatMap((line) => {
      const split = line.indexOf(' │ ');
      return split === -1 ? [] : [line.slice(split + 3)];
    });
    const initial = details();
    dashboardInput(component, '\t', '\x1b[6~');
    const scrolled = details();
    assert.notDeepEqual(scrolled, initial);
    dashboardInput(component, 'o', '/', 'running', '\r');
    assert.deepEqual(details(), scrolled);
  });
});

for (const [condition, update] of [
  ['disappeared', () => [bravo]],
  ['resumed', () => [{ ...alpha, attemptId: 'new-attempt' }]],
  ['filtered out', () => [{ ...alpha, output: undefined }]],
  ['terminal', () => [{ ...alpha, state: 'succeeded' as const, output: 'match-me' }]],
  ['unknown', () => [{ ...alpha, availability: 'unknown' as const, output: 'match-me' }]],
] as const) {
  test(`[U01] steer rejects the ${condition} attempt even without an intervening render`, async () => {
    let runs: readonly AgentRun[] = [{ ...alpha, output: 'match-me' }];
    const dispatches: DashboardControlIntent[] = [];
    await inDashboard(() => runs, {
      scopeToken: () => 'branch-1',
      onSteer: async (intent) => { dispatches.push(intent); return { state: 'delivered' }; },
    }, (component) => {
      dashboardInput(component, '/', 'match-me', '\r', 's', 'hurry');
      assert.match(text(component), /Enter send/);
      runs = update();
      dashboardInput(component, '\r');
      assert.deepEqual(dispatches, []);
      assert.match(text(component), /steer: rejected/);
    });
  });
}

test('[U01] a branch epoch change invalidates an otherwise identical cancel target', async () => {
  let token = 'branch-1';
  const dispatches: DashboardControlIntent[] = [];
  await inDashboard(() => [alpha], {
    scopeToken: () => token,
    onCancel: async (intent) => { dispatches.push(intent); return { state: 'delivered' }; },
  }, (component) => {
    dashboardInput(component, 'c');
    assert.match(text(component), /y confirm/);
    token = 'branch-2';
    dashboardInput(component, 'y');
    assert.deepEqual(dispatches, []);
    assert.match(text(component), /cancel: rejected.*scope/);
  });
});

test('[U01] a rejected prompt cannot revive, and rendering never checks the authority store', async () => {
  let runs = [alpha];
  let scopeChecks = 0;
  const dispatches: DashboardControlIntent[] = [];
  await inDashboard(() => runs, {
    scopeToken: () => { scopeChecks += 1; return 'branch-1'; },
    onCancel: async (intent) => { dispatches.push(intent); return { state: 'accepted' }; },
  }, (component) => {
    dashboardInput(component, 'c');
    assert.match(text(component), /y confirm/);
    runs = [bravo];
    assert.match(text(component), /cancel: rejected.*no longer visible/);
    runs = [alpha, bravo];
    assert.match(text(component), /cancel: rejected/);
    assert.equal(scopeChecks, 1);
    dashboardInput(component, 'y');
    assert.deepEqual(dispatches, []);
  });
});

test('[U01] no control authorization leaves the selected run read-only', async () => {
  const dispatches: DashboardControlIntent[] = [];
  await inDashboard(() => [alpha], {
    scopeToken: () => undefined,
    onCancel: async (intent) => { dispatches.push(intent); return { state: 'delivered' }; },
  }, (component) => {
    dashboardInput(component, 'c', 'y');
    assert.match(text(component), /read-only: no control authorization/);
    assert.deepEqual(dispatches, []);
  });
});

test('[U03] repeat confirmations do not reissue a command with an unknown receipt', async () => {
  const { promise: pending, resolve: settle } = Promise.withResolvers<{ state: 'unknown'; reason: string }>();
  const dispatches: DashboardControlIntent[] = [];
  await inDashboard(() => [alpha], {
    scopeToken: () => 'branch-1',
    onCancel: (intent) => { dispatches.push(intent); return pending; },
  }, async (component) => {
    dashboardInput(component, 'c', 'y', 'y', 'c', 'y');
    settle({ state: 'unknown', reason: 'no matching ACK' });
    await Promise.resolve();
    dashboardInput(component, 'y');
    assert.equal(dispatches.length, 1);
    const visible = component.render(120).slice(0, Math.floor(36 * 0.9)).join('\n');
    assert.match(visible, /cancel: unknown.*no matching ACK/);
    assert.doesNotMatch(text(component), /cancel: delivered|cancelled/);
  }, undefined, 36);
});

for (const exit of ['close', 'dispose'] as const) {
  test(`[U03] ${exit} stops render requests from an outstanding control`, async () => {
    const { promise: pending, resolve: settle } = Promise.withResolvers<{ state: 'delivered' }>();
    await inDashboard(() => [alpha], {
      scopeToken: () => 'branch-1',
      onSteer: () => pending,
    }, async (component, counters) => {
      dashboardInput(component, 's', 'hurry', '\r');
      assert.ok(counters.renders > 0);
      if (exit === 'close') {
        dashboardInput(component, 'q');
        assert.equal(counters.closes, 1);
      } else component.dispose?.();
      const before = counters.renders;
      settle({ state: 'delivered' });
      await Promise.resolve();
      assert.equal(counters.renders, before);
      assert.deepEqual(component.render(120), []);
    });
  });
}

test('dashboard sorts delegation groups without reordering members and keeps matched group headers', async () => {
  const first = { ...alpha, state: 'failed' as const, task: 'needle' };
  const second = { ...first, runId: 'same-role', attemptId: 'second-attempt', task: 'other' };
  const member = (run: AgentRun, itemIndex: number, name: string) => ({
    ref: { runId: run.runId, attemptId: run.attemptId },
    itemIndex, name, agentId: run.agentId, task: run.task, mode: run.mode, state: run.state,
    availability: 'known' as const, usage: run.usage,
  });
  const groups: Groups = () => [{
    key: 'batch-a', goal: 'A plan', mode: 'foreground', createdAt: 30, association: 'admission',
    members: [
      member(second, 2, 'Member two'),
      member(first, 0, 'Member one'),
      {
        itemIndex: 3, name: 'Not recorded', agentId: 'zulu', task: 'unavailable work', mode: 'foreground',
        state: 'missing', availability: 'unknown',
      },
    ],
    terminalCount: 2, successCount: 0, failedCount: 2, cancelledCount: 0, unknownCount: 1,
  }, {
    key: 'batch-b', goal: 'B plan', mode: 'foreground', createdAt: 20, association: 'admission',
    members: [member(bravo, 0, 'Other group')],
    terminalCount: 0, successCount: 0, failedCount: 0, cancelledCount: 0, unknownCount: 0,
  }];
  const dispatches: DashboardControlIntent[] = [];
  await inDashboard(() => [bravo, second, first], {
    scopeToken: () => 'branch-1',
    onCancel: async (intent) => { dispatches.push(intent); return { state: 'accepted' }; },
  }, (component) => {
    const before = text(component);
    assert.match(before, /A plan[\s\S]*Member one[\s\S]*Member two[\s\S]*B plan/);
    dashboardInput(component, 'o');
    assert.match(text(component), /B plan[\s\S]*A plan[\s\S]*Member one[\s\S]*Member two/);
    dashboardInput(component, 'o');
    assert.match(text(component), /B plan[\s\S]*A plan[\s\S]*Member one[\s\S]*Member two/);
    dashboardInput(component, '/', 'needle', '\r');
    const filtered = text(component);
    assert.match(filtered, /A plan.*1\/3[\s\S]*Member one/);
    assert.doesNotMatch(filtered, /B plan|Member two/);
    dashboardInput(component, '/', 'unavailable work', '\r', 'c', 'y');
    const missing = text(component);
    assert.match(missing, /A plan.*1\/3[\s\S]*Not recorded.*unknown/);
    assert.doesNotMatch(missing, /y confirm/);
    assert.deepEqual(dispatches, []);
  }, { sort: 'time', groups });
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
  assert.ok(listText(component!).indexOf('runner') < listText(component!).indexOf('worker'));
  assert.match(first, /<accent>/);
  assert.match(first, /<accent>/);
  component?.handleInput?.('o');
  const second = component?.render(100).join('\n') ?? '';
  assert.match(second, /o sort \(time\)/);
  assert.ok(listText(component!).indexOf('worker') < listText(component!).indexOf('runner'));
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
  assert.match(details, /worker.*✓/);
  assert.match(details, /Task/);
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
