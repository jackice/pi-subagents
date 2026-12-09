import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRuntimeInspection, showInspector, type InspectorTui } from '../../src/ui/inspector.ts';
import { displayWidth } from '../../src/ui/format.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'run-1', attemptId: 'attempt-1', agentId: 'worker', task: 'task', mode: 'background', state: 'running',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
  sessionPath: '/tmp/session.jsonl', parentRunId: 'parent',
};

test('formats runtime inspection fields', () => {
  const lines = formatRuntimeInspection(run);
  assert.ok(lines.includes('runId: run-1'));
  assert.ok(lines.some((line) => line.includes('background')));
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
  assert.ok(rendered.some((line) => line.trimEnd() === 'line one'));
  assert.ok(rendered.some((line) => line.includes('Esc close')));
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
  assert.ok(component?.render(80).some((line) => line.trimEnd() === 'first'));
  lines = ['second'];
  assert.ok(component?.render(80).some((line) => line.trimEnd() === 'second'));
});

test('inspector scrolls and filters lines', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void } | undefined;
  const many = Array.from({ length: 30 }, (_, index) => `line-${index}`);
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 12 } }, undefined, undefined, () => undefined);
      return 'closed';
    },
  }, 'Scroll', many);
  const first = component?.render(80).join('\n') ?? '';
  assert.match(first, /line-0/);
  assert.doesNotMatch(first, /line-20/);
  component?.handleInput?.('\x1b[B');
  component?.handleInput?.('\x1b[B');
  const scrolled = component?.render(80).join('\n') ?? '';
  assert.doesNotMatch(scrolled, /line-0/);
  assert.match(scrolled, /line-2/);

  component?.handleInput?.('/');
  for (const char of 'line-29') component?.handleInput?.(char);
  component?.handleInput?.('\r');
  const filtered = component?.render(80).join('\n') ?? '';
  assert.match(filtered, /\[filter: line-29\]/);
  assert.match(filtered, /line-29/);
  assert.doesNotMatch(filtered, /line-0\n/);
});

test('highlights all search matches', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void } | undefined;
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 20 } }, { inverse: (text: string) => `<<${text}>>` }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Search', ['alpha beta alpha']);
  component?.handleInput?.('/');
  for (const char of 'alpha') component?.handleInput?.(char);
  component?.handleInput?.('\r');
  const rendered = component?.render(80).join('\n') ?? '';
  assert.match(rendered, /<<alpha>> beta <<alpha>>/);
});

test('supports configured bold highlight', async () => {
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => undefined, terminal: { rows: 20 } }, { bold: (text: string) => `**${text}**`, inverse: (text: string) => `<<${text}>>` }, undefined, () => undefined);
      return 'closed';
    },
  }, 'Bold', ['alpha beta'], { highlight: 'bold' });
  component?.handleInput?.('/');
  for (const char of 'alpha') component?.handleInput?.(char);
  component?.handleInput?.('\r');
  assert.match(component?.render(80).join('\n') ?? '', /\*\*alpha\*\* beta/);
  component?.dispose?.();
});

test('[T53] inspection shows review, cleanup and availability as separate facts', () => {
  const run = {
    runId: 'r1', attemptId: 'a1', agentId: 'reviewer', task: 't', mode: 'foreground', state: 'succeeded',
    cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'complete' }, cleanup: 'unknown',
    revision: 2, verdict: 'fail', availability: 'unknown',
  } as never;
  const lines = formatRuntimeInspection(run).join('\n');
  assert.match(lines, /Cleanup: unknown · Review: FAIL/);
  assert.match(lines, /availability: unknown/);
  const unverified = formatRuntimeInspection({ ...(run as object), verdict: undefined, structured: { note: 'x' } } as never).join('\n');
  assert.match(unverified, /Review: unverified/);
});

test('[T53] inspector keeps CJK lines within the width budget', async () => {
  const tui: InspectorTui = { requestRender: () => {}, terminal: { rows: 20 } };
  let component: { render(width: number): readonly string[] } | undefined;
  const ui = {
    custom: async (factory: (tui: InspectorTui, theme: unknown, kb: unknown, done: (v: unknown) => void) => { render(width: number): readonly string[]; invalidate(): void; handleInput?(data: string): void; dispose?(): void }) => {
      component = factory(tui, {}, undefined, () => undefined);
      return undefined;
    },
  };
  await showInspector(ui as never, '审查', ['中文字符'.repeat(40), 'mixed 中文 and ascii '.repeat(10)], { highlight: 'inverse' });
  const rendered = component?.render(40) ?? [];
  for (const line of rendered) assert.ok(displayWidth(line) <= 40, line);
});
