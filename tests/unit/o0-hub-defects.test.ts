import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { showHub } from '../../src/ui/hub.ts';
import type { TranscriptPage } from '../../src/observation/attempt-transcript.ts';

interface Component {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  dispose?(): void;
}

function transcriptPage(text: string): TranscriptPage {
  return {
    coverage: 'exact',
    live: 'live',
    entries: [{ kind: 'assistant', key: text, text, complete: true }],
    warnings: [],
    truncated: false,
    revision: 1,
    sourceBytes: 1,
  };
}

function delayedReader(text: string): { reader: never; resolve: () => void } {
  const gate = Promise.withResolvers<void>();
  return {
    reader: {
      load: async () => {
        await gate.promise;
        return transcriptPage(text);
      },
      loadOlder: async () => transcriptPage(text),
      dispose: () => {},
    } as never,
    resolve: () => gate.resolve(),
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function runFixture(dir: string): AgentRun {
  return {
    runId: 'run-o0', attemptId: 'attempt-o0', agentId: 'probe', task: 'observe', mode: 'background',
    state: 'running', cwd: dir, tools: [], queuedAt: 1, startedAt: 2,
    usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1, sessionId: 's', branchId: 'b',
  };
}

test('[O0-D14] 重复 t 后，较早的迟到加载不能覆盖较新的 transcript', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o0-hub-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = runFixture(dir);
  const first = delayedReader('OLD TRANSCRIPT');
  const second = delayedReader('NEW TRANSCRIPT');
  let calls = 0;
  const readers = [first, second];
  let component: Component | undefined;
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
    settings: { sort: 'time', colors: {} },
    transcript: () => ({ reader: readers[calls++]!.reader }),
  }, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  component.handleInput?.('t');
  second.resolve();
  await flushMicrotasks();
  assert.match(component.render(100).join('\n'), /NEW TRANSCRIPT/);
  first.resolve();
  await flushMicrotasks();
  const shown = component.render(100).join('\n');
  assert.match(shown, /NEW TRANSCRIPT/);
  assert.doesNotMatch(shown, /OLD TRANSCRIPT/);
  component.dispose?.();
});

test('[O0-D05] transcript 打开后刷新会重新获取可信绑定', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = await mkdtemp(path.join(tmpdir(), 'o0-hub-binding-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = runFixture(dir);
  let calls = 0;
  let subscribed: (() => void) | undefined;
  let component: Component | undefined;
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
    subscribe: (listener) => { subscribed = listener; return () => {}; },
    settings: { sort: 'time', colors: {} },
    transcript: () => {
      calls += 1;
      const immediate = delayedReader('LIVE TRANSCRIPT');
      immediate.resolve();
      return { reader: immediate.reader };
    },
  }, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  await flushMicrotasks();
  assert.equal(calls, 1);
  subscribed?.();
  t.mock.timers.tick(150);
  await flushMicrotasks();
  assert.ok(calls >= 2, `expected a refreshed trusted binding, got ${calls} call(s)`);
  component.dispose?.();
});
