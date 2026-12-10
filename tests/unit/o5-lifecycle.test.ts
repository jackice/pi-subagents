import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { showHub } from '../../src/ui/hub.ts';

interface Component {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  dispose?(): void;
}

const run: AgentRun = {
  runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'task', mode: 'foreground', state: 'running',
  cwd: '/tmp', tools: [], queuedAt: 1, startedAt: 2, usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1,
};

async function open(t: test.TestContext): Promise<{
  component: Component;
  runs: () => number;
  groups: () => number;
  emit: () => void;
  disposed: () => boolean;
  dir: string;
}> {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = await mkdtemp(path.join(tmpdir(), 'o5-hub-'));
  let component: Component | undefined;
  let runsCalls = 0;
  let groupsCalls = 0;
  let listener: (() => void) | undefined;
  let unsubscribed = 0;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => { runsCalls += 1; return [run]; },
    groups: () => { groupsCalls += 1; return []; },
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => run,
    subscribe: (next: () => void) => { listener = next; return () => { unsubscribed += 1; }; },
    settings: { sort: 'time', colors: {} },
  } as never, { page: 'runs' });
  assert.ok(component);
  return {
    component,
    runs: () => runsCalls,
    groups: () => groupsCalls,
    emit: () => listener?.(),
    disposed: () => unsubscribed > 0,
    dir,
  };
}

test('[O5-Q27] Hub 快照按事件失效，render 不重复调用 host', async (t) => {
  const hub = await open(t);
  t.after(async () => { hub.component.dispose?.(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.component.render(120);
  hub.component.render(120);
  hub.component.render(120);
  assert.equal(hub.runs(), 1);
  hub.emit();
  hub.emit();
  t.mock.timers.tick(100);
  hub.component.render(120);
  assert.equal(hub.runs(), 2, 'burst of source events must coalesce into one refresh');
});

test('[O5-Q27] close 释放订阅与 transcript reader', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o5-transcript-'));
  let component: Component | undefined;
  let disposed = 0;
  let unsubscribed = 0;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [run],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => run,
    subscribe: () => () => { unsubscribed += 1; },
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      reader: {
        load: async () => ({ coverage: 'exact', live: 'live', entries: [], warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
        loadOlder: async () => ({ coverage: 'exact', live: 'live', entries: [], warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
        dispose: () => { disposed += 1; },
      } as never,
    }),
  } as never, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  component.dispose?.();
  assert.equal(disposed, 1);
  assert.equal(unsubscribed, 1);
  await rm(dir, { recursive: true, force: true });
});
