import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRuntimeInspection, showInspector } from '../../src/ui/inspector.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'run-1', attemptId: 'attempt-1', agentId: 'worker', task: 'task', mode: 'background', state: 'running',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  sessionPath: '/tmp/session.jsonl', parentRunId: 'parent',
};

test('formats runtime inspection fields', () => {
  const lines = formatRuntimeInspection(run);
  assert.ok(lines.includes('runId: run-1'));
  assert.ok(lines.includes('mode: background'));
  assert.ok(lines.includes('sessionPath: /tmp/session.jsonl'));
});

test('inspector renders title, lines, and Esc hint', async () => {
  let rendered: readonly string[] = [];
  await showInspector({
    custom: async (factory) => {
      const component = factory({ requestRender: () => undefined }, undefined, undefined, () => undefined);
      rendered = component.render(80);
      component.dispose?.();
      return 'closed';
    },
  }, 'Inspector title', ['line one']);
  assert.match(rendered[0] ?? '', /Inspector title/);
  assert.ok(rendered.some((line) => line === 'line one'));
  assert.ok(rendered.some((line) => line.includes('Esc close · live')));
});

test('inspector re-reads lines on each render', async () => {
  let lines = ['first'];
  let component: { render(width: number): readonly string[] } | undefined;
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined }, undefined, undefined, () => undefined);
      return 'closed';
    },
  }, 'Live', () => lines);
  assert.ok(component?.render(80).some((line) => line === 'first'));
  lines = ['second'];
  assert.ok(component?.render(80).some((line) => line === 'second'));
});
