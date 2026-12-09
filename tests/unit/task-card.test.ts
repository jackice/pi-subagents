import assert from 'node:assert/strict';
import test from 'node:test';
import { displayWidth, plainTheme } from '../../src/ui/format.ts';
import { createTaskCardRenderers } from '../../src/ui/tool-card.ts';

const theme = { fg: (_token: string, text: string) => text, bold: (text: string) => text };
theme.fg = (_token, text) => text;

function context(pad: number, state: Record<string, unknown> = {}) {
  return { state, argsComplete: true, outputPad: pad } as never;
}

const args = { action: 'run', goal: '审查当前改动', mode: 'foreground', tasks: [{ agent: 'spec-reviewer', name: 'SpecReview' }, { agent: 'quality-reviewer' }] };

test('[T49] renderCall produces one card and renders nothing once the result exists', () => {
  const renderers = createTaskCardRenderers();
  const state: { hasResult?: boolean } = {};
  const call = renderers.renderCall(args, theme as never, context(0, state));
  const before = call.render(80).join('\n');
  assert.match(before, /Task/);
  assert.equal(before.split('╭').length - 1, 1, 'exactly one top border');
  assert.match(before, /SpecReview \/ spec-reviewer/);
  state.hasResult = true;
  assert.deepEqual([...call.render(80)], [], 'the call slot must render nothing after a result');
});

test('[T49] renderResult replaces the call card and shows verdict separately from state', () => {
  const renderers = createTaskCardRenderers();
  const state: { hasResult?: boolean } = {};
  const result = {
    details: {
      goal: '审查当前改动',
      mode: 'foreground',
      items: [
        { index: 0, name: 'SpecReview', agentId: 'spec-reviewer', ref: { runId: 'run-spec', attemptId: 'attempt-spec' }, outcome: { kind: 'terminal', result: { state: 'succeeded', verdict: 'pass' } } },
        { index: 1, name: 'QualityReview', agentId: 'quality-reviewer', ref: { runId: 'run-quality', attemptId: 'attempt-quality' }, outcome: { kind: 'terminal', result: { state: 'succeeded', verdict: 'fail' } } },
      ],
    },
  };
  const rendered = renderers.renderResult(result, { expanded: false, isPartial: false }, theme as never, context(0, state)).render(80).join('\n');
  assert.equal(rendered.split('╭').length - 1, 1);
  assert.match(rendered, /SpecReview \/ spec-reviewer · succeeded · Review PASS/);
  assert.match(rendered, /QualityReview \/ quality-reviewer · succeeded · Review FAIL/);
  assert.match(rendered, /2\/2 finished/);
  assert.match(rendered, /Expand for details/);
  assert.doesNotMatch(rendered, /run-spec/, 'collapsed card must not show full refs');
  const expanded = renderers.renderResult(result, { expanded: true, isPartial: false }, theme as never, context(0, { hasResult: true })).render(80).join('\n');
  assert.match(expanded, /run run-spec/);
  assert.match(expanded, /attempt attempt-quality/);
  assert.doesNotMatch(expanded, /Expand for details/);
  assert.equal(state.hasResult, true);
});

test('[T49] unknown states never render as success and verdict stays unverified', () => {
  const renderers = createTaskCardRenderers();
  const rendered = renderers.renderResult(
    { details: { goal: 'g', mode: 'background', items: [{ index: 0, agentId: 'reviewer', outcome: { kind: 'admitted' } }] } },
    { expanded: false, isPartial: false },
    theme as never,
    context(0),
  ).render(60).join('\n');
  assert.match(rendered, /admitted/);
  assert.doesNotMatch(rendered, /✓|Succeeded/, 'admitted must not look like success');
});

test('[T49] outputPad is applied exactly once and lines stay within the outer width', () => {
  const renderers = createTaskCardRenderers();
  for (const pad of [0, 1, 2, 4]) {
    const rendered = renderers.renderCall({ ...args, goal: 'x'.repeat(400) }, theme as never, context(pad)).render(40);
    for (const line of rendered) {
      assert.ok(displayWidth(line) <= 40, `pad=${pad} width=${displayWidth(line)}`);
      const leading = line.length - line.trimStart().length;
      assert.ok(leading >= pad, `pad=${pad} must be applied`);
    }
  }
});

test('[T49] extreme widths degrade without throwing', () => {
  const renderers = createTaskCardRenderers();
  const call = renderers.renderCall(args, theme as never, context(2));
  assert.deepEqual([...call.render(0)], []);
  const narrow = call.render(2);
  for (const line of narrow) assert.ok(displayWidth(line) <= 2);
  assert.match(plainThemeFg(renderers.renderCall(args, theme as never, context(0)).render(120)), /Task/);
});

function plainThemeFg(lines: readonly string[]): string {
  void plainTheme;
  return lines.join('\n');
}

test('[T49] an error result without members is rendered as an error, never success', () => {
  const renderers = createTaskCardRenderers();
  const rendered = renderers.renderResult({ details: null, isError: true }, { expanded: false, isPartial: false }, theme as never, context(0)).render(60).join('\n');
  assert.match(rendered, /✗/);
  assert.doesNotMatch(rendered, /✓/);
});

test('[T49] an empty receipt without isError is rendered as an error, never success', () => {
  const renderers = createTaskCardRenderers();
  const rendered = renderers.renderResult({ details: { version: 1, goal: 'x', mode: 'foreground', items: [] }, isError: false }, { expanded: false, isPartial: false }, theme as never, context(0)).render(60).join('\n');
  assert.match(rendered, /✗/);
  assert.doesNotMatch(rendered, /✓/);
});

test('[U05] a receipt keeps its original refs and orders saved members by index', () => {
  const renderers = createTaskCardRenderers();
  const result = { details: { goal: 'batch', mode: 'foreground', items: [
    { index: 1, name: 'Second reviewer', agentId: 'reviewer', ref: { runId: 'two', attemptId: 'original-two' }, outcome: { kind: 'terminal', result: { state: 'succeeded' } } },
    { index: 0, name: 'First reviewer', agentId: 'reviewer', ref: { runId: 'one', attemptId: 'original-one' }, outcome: { kind: 'terminal', result: { runId: 'one', attemptId: 'new-one', state: 'succeeded' } } },
  ] } };
  const text = renderers.renderResult(result, { expanded: true, isPartial: false }, plainTheme(), context(0)).render(120).join('\n');
  assert.deepEqual(text.match(/(?:First|Second) reviewer/gu), ['First reviewer', 'Second reviewer']);
  assert.match(text, /original-one/u);
  assert.doesNotMatch(text, /new-one/u);
  assert.match(text, /1\/2 finished.*1 unknown/u, 'a result from another attempt is not counted as an invocation result');
});

test('[U06] a partial result is not a successful invocation and only shows observed usage', () => {
  const renderers = createTaskCardRenderers();
  const result = { details: { goal: 'review', mode: 'foreground', items: [
    { index: 0, agentId: 'reviewer', ref: { runId: 'r', attemptId: 'admitted-attempt' }, outcome: {
      kind: 'terminal', result: { state: 'succeeded', verdict: 'fail', usage: { completeness: 'partial', input: 37 } },
    } },
  ] } };
  const lines = renderers.renderResult(result, { expanded: false, isPartial: true }, plainTheme(), context(0)).render(120);
  assert.doesNotMatch(lines[0] ?? '', /✓/u);
  const text = lines.join('\n');
  assert.match(text, /succeeded · Review FAIL/u);
  assert.match(text, /partial.*37 input/u);
  assert.doesNotMatch(text, /output|total|responses/u);
});

test('[U06] a saved single-attempt result has the same availability and usage semantics', () => {
  const renderers = createTaskCardRenderers();
  const result = { details: {
    runId: 'run', attemptId: 'fixed', mode: 'background', agentId: 'worker', task: 'task',
    state: 'running', availability: 'unknown', usage: { completeness: 'partial', input: 15 },
  } };
  const text = renderers.renderResult(result, { expanded: true, isPartial: false }, plainTheme(), context(0)).render(120).join('\n');
  assert.match(text, /worker · disconnected/u);
  assert.match(text, /partial.*15 input/u);
  assert.match(text, /attempt fixed/u);
  assert.doesNotMatch(text, /✓/u);
});
