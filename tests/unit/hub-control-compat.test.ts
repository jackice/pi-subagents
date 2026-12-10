import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { showHub } from '../../src/ui/hub.ts';

function run(runId: string, attemptId: string, queuedAt: number): AgentRun {
  return {
    runId, attemptId, agentId: runId === 'alpha-run' ? 'alpha' : 'bravo', task: 'task', mode: 'foreground',
    state: 'running', cwd: '/tmp', tools: [], queuedAt, startedAt: queuedAt + 1,
    usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1,
  };
}

const alpha = run('alpha-run', 'alpha-attempt', 1);
const bravo = run('bravo-run', 'bravo-attempt', 20);

async function mount(initial: AgentRun[]) {
  let runs = initial;
  let scope = 'branch-1';
  let notify: (() => void) | undefined;
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const intents: Array<{ kind: 'cancel' | 'steer'; ref: { runId: string; attemptId: string }; commandId: string; message?: string }> = [];
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => never) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {}) as never;
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => runs,
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: (ref: { runId: string; attemptId: string }) => runs.find((entry) => entry.runId === ref.runId && entry.attemptId === ref.attemptId),
    settings: { sort: 'state', colors: {} },
    subscribe: (listener: () => void) => { notify = listener; return () => { notify = undefined; }; },
    scopeToken: () => scope,
    onCancel: async (intent: { ref: { runId: string; attemptId: string }; commandId: string }) => { intents.push({ kind: 'cancel', ref: intent.ref, commandId: intent.commandId }); return { state: 'accepted' }; },
    onSteer: async (intent: { ref: { runId: string; attemptId: string }; commandId: string }, message: string) => { intents.push({ kind: 'steer', ref: intent.ref, commandId: intent.commandId, message }); return { state: 'delivered' }; },
  } as never, { page: 'runs' });
  assert.ok(component);
  const setRuns = async (next: AgentRun[]): Promise<void> => {
    runs = next;
    notify?.();
    await new Promise((resolve) => setTimeout(resolve, 140));
  };
  return {
    component,
    intents,
    setRuns,
    setScope: (next: string) => { scope = next; },
  };
}

test('[U01] cancel keeps the original attempt and command across a reordered refresh', async () => {
  const hub = await mount([alpha]);
  hub.component.render(120);
  hub.component.handleInput?.('c');
  assert.match(hub.component.render(120).join('\n'), /cancel alpha-run\/alpha-attemp/i);
  await hub.setRuns([bravo, alpha]);
  assert.match(hub.component.render(120).join('\n'), /cancel alpha-run\/alpha-attemp/i);
  hub.component.handleInput?.('y');
  await Promise.resolve();
  assert.equal(hub.intents.length, 1);
  assert.deepEqual(hub.intents[0]?.ref, { runId: alpha.runId, attemptId: alpha.attemptId });
  assert.ok(hub.intents[0]?.commandId);
  hub.component.dispose?.();
});

test('[U01] steer keeps the original attempt and command across a reordered refresh', async () => {
  const hub = await mount([alpha]);
  hub.component.render(120);
  hub.component.handleInput?.('s');
  for (const char of 'hurry') hub.component.handleInput?.(char);
  await hub.setRuns([bravo, alpha]);
  hub.component.handleInput?.('\r');
  await Promise.resolve();
  assert.equal(hub.intents.length, 1);
  assert.deepEqual(hub.intents[0]?.ref, { runId: alpha.runId, attemptId: alpha.attemptId });
  assert.equal(hub.intents[0]?.message, 'hurry');
  hub.component.dispose?.();
});

test('[U01] a branch epoch change invalidates an otherwise identical cancel target', async () => {
  const hub = await mount([alpha]);
  hub.component.render(120);
  hub.component.handleInput?.('c');
  hub.setScope('branch-2');
  hub.component.handleInput?.('y');
  await Promise.resolve();
  assert.equal(hub.intents.length, 0);
  assert.match(hub.component.render(120).join('\n'), /scope changed/);
  hub.component.dispose?.();
});
