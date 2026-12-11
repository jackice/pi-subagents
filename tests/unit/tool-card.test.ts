import assert from 'node:assert/strict';
import { plainTheme } from '@jackice/pi-ui';
import test from 'node:test';
import { toolCardLines } from '../../src/ui/tool-card.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: '12345678-abcd', attemptId: 'a', agentId: 'worker', task: 'task', mode: 'foreground',
  state: 'succeeded', cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'partial' },
  cleanup: 'confirmed', revision: 1, output: 'line1\nline2\nline3', lastTool: 'read',
};

test('renders compact and expanded run cards', () => {
  const compact = toolCardLines({ details: run }, false);
  assert.match(compact[0] ?? '', /subagent worker · ✓ succeeded · 12345678/);
  assert.match(compact.join('\n'), /tool: read/);
  assert.match(compact.join('\n'), /line1/);
  assert.doesNotMatch(compact.join('\n'), /line3/);
  const expanded = toolCardLines({ details: run }, true);
  assert.match(expanded.join('\n'), /line3/);
});

test('renders batch and text fallbacks', () => {
  const batch = toolCardLines({ details: { runs: [run, { ...run, runId: '87654321', agentId: 'planner' }] } }, false);
  assert.match(batch[0] ?? '', /2 runs/);
  const text = toolCardLines({ content: [{ type: 'text', text: 'hello\nworld' }] }, false);
  assert.deepEqual(text, ['hello', 'world']);
});

test('text component wraps long lines instead of truncating', async () => {
  const { createTextComponent } = await import('../../src/ui/tool-card.ts');
  const lines = createTextComponent(['word '.repeat(30)]).render(40);
  assert.ok(lines.length > 1);
  assert.ok(lines.every((line) => line.length <= 40));
});

test('invalid task results render one compact rejection card', async () => {
  const { createTaskCardRenderers } = await import('../../src/ui/tool-card.ts');
  const renderers = createTaskCardRenderers();
  const component = renderers.renderResult({
    content: [{ type: 'text', text: 'agent not found: pi' }],
    details: undefined,
    isError: true,
  }, { expanded: false, isPartial: false }, {} as never, {
    state: { hasResult: false, hasCall: true } as never,
    outputPad: 1,
  } as never);
  const text = component.render(80).join('\n');
  assert.match(text, /Task rejected/);
  assert.match(text, /agent not found: pi/);
  assert.doesNotMatch(text, /0 agents/);
});

test('running attempt details expose the observation session path', async () => {
  const { formatAttemptDetail } = await import('../../src/ui/detail.ts');
  const lines = formatAttemptDetail({
    ...run,
    state: 'running',
    endedAt: undefined,
    output: undefined,
    observation: { sessionPath: '/tmp/child.jsonl', coverage: 'exact', startAnchor: 'root' },
  }, 80);
  const text = lines.join('\n');
  assert.match(text, /sessionPath: \/tmp\/child\.jsonl \(observing\)/);
});

test('[UX15-Q09] Task header exposes aggregate state instead of an ambiguous check', async () => {
  const { createTaskCardRenderers } = await import('../../src/ui/tool-card.ts');
  const renderers = createTaskCardRenderers();
  const details = {
    mode: 'foreground',
    items: [{
      index: 0, agentId: 'reviewer', ref: { runId: run.runId, attemptId: run.attemptId },
      progress: { state: 'succeeded', availability: 'known' },
      outcome: { kind: 'terminal', result: run },
    }],
  };
  const card = renderers.renderResult({ details, isError: false }, { expanded: false, isPartial: false }, plainTheme(), {
    state: { hasResult: true } as never,
    outputPad: 1,
  } as never);
  const text = card.render(120).join('\n');
  assert.match(text, /succeeded · 1 agent · foreground/);
});

test('[UX15-Q09] 状态文字通过结构化 header 获得 success tone', async () => {
  const { createTaskCardRenderers } = await import('../../src/ui/tool-card.ts');
  const base = plainTheme();
  const seen: Array<[string, string]> = [];
  const theme = {
    ...base,
    fg: (tone: string, text: string) => {
      seen.push([tone, text]);
      return base.fg(tone as never, text);
    },
  };
  const renderers = createTaskCardRenderers();
  const details = {
    mode: 'foreground',
    items: [{
      index: 0, agentId: 'reviewer', ref: { runId: run.runId, attemptId: run.attemptId },
      progress: { state: 'succeeded', availability: 'known' },
      outcome: { kind: 'terminal', result: run },
    }],
  };
  const card = renderers.renderResult({ details, isError: false }, { expanded: false, isPartial: false }, theme as never, {
    state: { hasResult: true } as never,
    outputPad: 1,
  } as never);
  card.render(120);
  assert.ok(seen.some(([tone, text]) => tone === 'success' && text.includes('succeeded')), JSON.stringify(seen));
  assert.ok(!seen.some(([tone, text]) => tone === 'muted' && text.includes('succeeded')), JSON.stringify(seen));
});
