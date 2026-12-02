import assert from 'node:assert/strict';
import test from 'node:test';
import { formatHudLines } from '../../src/ui/hud.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const base: AgentRun = {
  runId: 'r', attemptId: 'a', agentId: 'worker', task: 'x', mode: 'background', state: 'running',
  cwd: '/tmp', tools: ['read'], queuedAt: Date.now() - 65_000, startedAt: Date.now() - 65_000,
  usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
};

test('hud is empty without active runs and hides terminal runs', () => {
  assert.deepEqual(formatHudLines([]), []);
  assert.deepEqual(formatHudLines([{ ...base, state: 'succeeded' }]), []);
});

test('hud summarizes active states, elapsed time, and last tool', () => {
  const lines = formatHudLines([
    { ...base, lastTool: 'read' },
    { ...base, runId: 'r2', agentId: 'planner', state: 'queued', queuedAt: Date.now(), startedAt: undefined },
  ]);
  assert.match(lines[0] ?? '', /Subagents: 1 running · 1 queued/);
  assert.match(lines[1] ?? '', /worker\s+running\s+1:0\d · read/);
  assert.match(lines[2] ?? '', /planner\s+queued/);
});

test('hud caps the visible rows', () => {
  const runs = Array.from({ length: 7 }, (_, index) => ({ ...base, runId: `r${index}` }));
  const lines = formatHudLines(runs);
  assert.equal(lines.length, 7);
  assert.match(lines.at(-1) ?? '', /\+2 more/);
});

test('hud degrades to one line on narrow terminals', () => {
  const lines = formatHudLines([base, { ...base, runId: 'r2' }], 20);
  assert.deepEqual(lines, ['Subagents: 2 active']);
  assert.ok(lines.every((line) => line.length <= 20));
});

test('hud never exceeds extreme narrow widths', () => {
  const active = { ...base, state: 'running' as const, lastTool: 'read', endedAt: undefined };
  for (const width of [0, 1, 2, 10]) {
    for (const line of formatHudLines([active], width)) {
      assert.ok(line.length <= width, `width ${width} line ${JSON.stringify(line)}`);
    }
  }
});
