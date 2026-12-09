import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAttemptDetail } from '../../src/ui/detail.ts';
import { displayWidth, dropLastGrapheme, graphemeCount, graphemePreview, highlightQuery } from '../../src/ui/format.ts';
import { showDashboard, type DashboardComponent } from '../../src/ui/dashboard.ts';
import { showInspector } from '../../src/ui/inspector.ts';
import { createTaskCardRenderers } from '../../src/ui/tool-card.ts';
import { plainTheme } from '../../src/ui/format.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const run: AgentRun = {
  runId: 'run-h2', attemptId: 'attempt-h2', agentId: 'reviewer', task: '审查 blog.html',
  mode: 'foreground', state: 'succeeded', cwd: '/work', tools: ['read', 'grep'],
  queuedAt: 1, startedAt: 10, endedAt: 1000,
  usage: { completeness: 'partial', input: 3697, output: 2059, modelRequests: 2 },
  cleanup: 'confirmed', revision: 1,
  output: '确定问题：\n\n- 对比度不足\n- 缺少跳转链接\n\n```text\ncode\n```',
};

const overlay = <T extends object>(inspect: (component: { render(width: number): readonly string[]; handleInput?(data: string): void }) => T, rows = 30) =>
  async (factory: (tui: { requestRender(): void; terminal: { rows: number } }, theme: unknown, kb: unknown, done: (value: unknown) => void) => never) => {
    const component = (factory as unknown as (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => { render(width: number): readonly string[]; handleInput?(data: string): void; invalidate(): void; dispose?(): void })(
      { requestRender: () => {}, terminal: { rows } }, {}, undefined, () => {},
    );
    try { return inspect(component); } finally { component.dispose?.(); }
  };

test('[U07] detail sections keep order and Usage is formatted, not JSON', () => {
  const lines = formatAttemptDetail(run, 76);
  const text = lines.join('\n');
  assert.ok(text.indexOf('Task') < text.indexOf('Execution'));
  assert.ok(text.indexOf('Execution') < text.indexOf('Result'));
  assert.ok(text.indexOf('Result') < text.indexOf('Details'));
  assert.match(text, /Usage: partial · 3,697 input · 2,059 output · 5,756 total/);
  assert.doesNotMatch(text, /"input"/);
  assert.match(text, /runId: run-h2/);
  assert.match(text, /attemptId: attempt-h2/);
});

test('[U07] error keeps logical lines and stays ahead of details', () => {
  const failed = { ...run, state: 'failed' as const, error: '第一行\n第二行' };
  const text = formatAttemptDetail(failed, 70).join('\n');
  assert.match(text, /Error:\n第一行\n第二行/);
  assert.ok(text.indexOf('Error:') < text.indexOf('Details'));
});

test('[U08] result preview preserves paragraphs, lists and fences up to grapheme budget', () => {
  const text = formatAttemptDetail(run, 76).join('\n');
  assert.match(text, /- 对比度不足\n- 缺少跳转链接/);
  assert.match(text, /```text\ncode\n```/);
});

test('[U08] over-budget result is grapheme-truncated with an exact inspect command', () => {
  const long = `${'中'.repeat(1999)}😀尾`;
  const text = formatAttemptDetail({ ...run, output: long }, 120).join('\n');
  assert.match(text, /… truncated — use \/subagents inspect run-h2 --attempt attempt-h2/);
  assert.doesNotMatch(text, /\uFFFD/);
});

test('[U09] ANSI/OSC/bidi payloads never reach the rendered detail', () => {
  const dirty = '\u001b[31mred\u001b[0m\u001b]8;;https://x\u0007link\u001b]8;;\u0007 \u202eRTL';
  const text = formatAttemptDetail({ ...run, output: dirty }, 80).join('\n');
  assert.doesNotMatch(text, /\u001b|\u0007/);
  assert.doesNotMatch(text, /\u202e/);
});

test('[U09] grapheme helpers do not split combining or ZWJ sequences', () => {
  assert.equal(graphemeCount('👨‍👩‍👧‍👦'), 1);
  assert.equal(graphemePreview('e\u0301x', 1).text, 'e\u0301');
  assert.equal(dropLastGrapheme('a👨‍👩‍👧‍👦'), 'a');
  assert.equal(dropLastGrapheme('a\u0301'), '');
});

test('[U09] case folding that changes length degrades without corrupting the line', () => {
  const line = 'İstanbul 中文';
  const out = highlightQuery(line, 'i', { inverse: (text) => `<<${text}>>` }, 'inverse');
  assert.equal(out.replace(/<<|>>/gu, ''), line);
  assert.match(out, /İstanbul/);
});

test('[U10] inspector honors the 90% height budget and returns [] at zero', async () => {
  const sizes: number[] = [];
  for (const rows of [0, 1, 2, 10, 30]) {
    let component: { render(width: number): readonly string[] } | undefined;
    await showInspector({
      custom: async (factory) => {
        component = factory({ requestRender: () => {}, terminal: { rows } }, undefined, undefined, () => {});
        sizes.push(component.render(40).length);
        return 'closed';
      },
    }, 'Height', ['一', '二', '三']);
  }
  assert.deepEqual(sizes, [0, 0, 1, 7, 7]);
});

test('[U10] dashboard fits real height budgets and extreme widths', async () => {
  const budgets: Array<{ rows: number; max: number; lines: number }> = [];
  for (const rows of [0, 1, 2, 6, 30]) {
    let component: DashboardComponent | undefined;
    await showDashboard({
      custom: async (factory) => {
        component = factory({ requestRender: () => {}, terminal: { rows } }, undefined, undefined, () => {});
        const lines = component.render(80);
        budgets.push({ rows, max: Math.floor(rows * 0.9), lines: lines.length });
        return 'closed';
      },
    }, 'Height', () => [run]);
    for (const width of [0, 1, 2, 10, 20, 40, 63, 64, 80, 120, 240]) {
      for (const line of component?.render(width) ?? []) assert.ok(displayWidth(line) <= width, `${width}: ${line}`);
    }
  }
  for (const entry of budgets) assert.ok(entry.lines <= entry.max, JSON.stringify(entry));
});

test('[U10] dashboard keeps the selected ref across resize', async () => {
  let component: DashboardComponent | undefined;
  const other = { ...run, runId: 'run-other', attemptId: 'attempt-other', agentId: 'architect', queuedAt: 0 };
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, undefined, undefined, () => {});
      return 'closed';
    },
  }, 'Resize', () => [other, run]);
  component?.render(80);
  component?.handleInput?.('\x1b[B');
  assert.match(component?.render(80).join('\n') ?? '', /runId: run-h2/);
  assert.match(component?.render(64).join('\n') ?? '', /runId: run-h2|runId: run-h2/);
  component?.handleInput?.('\t');
  assert.match(component?.render(64).join('\n') ?? '', /Task/);
  component?.handleInput?.('\t');
  assert.match(component?.render(20).join('\n') ?? '', /reviewer/);
});

test('[U11] query-shaped results never invent an execution state', () => {
  const renderers = createTaskCardRenderers();
  const context = () => ({ state: {}, outputPad: 1 });
  const query = { details: { state: 'found', receipt: { state: 'delivered' } }, isError: false };
  const rendered = renderers.renderResult(query, { expanded: false, isPartial: false }, plainTheme(), context()).render(60).join('\n');
  assert.match(rendered, /Control/);
  assert.doesNotMatch(rendered, /0 agents|· queued|· running|succeeded/);
});

test('[U11] list, status, wait and error receipts never render as an execution Task', () => {
  const renderers = createTaskCardRenderers();
  const context = () => ({ state: {}, outputPad: 1 });
  const render = (shape: { details: unknown; isError: boolean }) => renderers.renderResult(shape, { expanded: false, isPartial: false }, plainTheme(), context()).render(80).join('\n');
  const agents = render({ details: { agents: [{ id: 'worker', description: 'w', tools: ['read'], mutating: false }] }, isError: false });
  assert.match(agents, /Agents/);
  assert.doesNotMatch(agents, /Task|0 agents|queued|succeeded/);
  const runs = render({ details: { runs: [{ runId: 'r1', attemptId: 'a1', agent: 'worker', mode: 'background', state: 'queued', cleanup: 'pending' }] }, isError: false });
  assert.match(runs, /Runs/);
  assert.doesNotMatch(runs, /Task|0 agents/);
  const control = render({ details: { state: 'found', receipt: { state: 'delivered', commandId: 'c1' } }, isError: false });
  assert.match(control, /Control/);
  assert.doesNotMatch(control, /Task|agents/);
  for (const shape of [
    { details: { items: [{ index: 0, agentId: 'worker', ref: { runId: 'r1', attemptId: 'a1' }, outcome: { kind: 'admitted' } }] }, isError: false },
    { details: { items: [{ index: 0, agentId: 'worker', outcome: { kind: 'unavailable', reason: 'missing' } }] }, isError: false },
    { details: null, isError: true },
  ]) {
    const rendered = render(shape);
    assert.doesNotMatch(rendered, /✓|· succeeded|Review PASS/, rendered);
  }
});

test('[U13] HUD disconnects background work explicitly and stays within one line when narrow', async () => {
  const { formatHudLines } = await import('../../src/ui/hud.ts');
  const background = { ...run, state: 'running' as const, mode: 'background' as const, availability: 'unknown' as const, endedAt: undefined };
  const wide = formatHudLines([background], 80).join('\n');
  assert.match(wide, /disconnected/);
  assert.doesNotMatch(wide, /\brunning\b/);
  const narrow = formatHudLines([background], 40);
  assert.equal(narrow.length, 1);
  assert.ok(displayWidth(narrow[0] ?? '') <= 40);
  assert.match(narrow[0] ?? '', /disconnected/);
});
