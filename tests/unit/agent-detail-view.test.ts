import assert from 'node:assert/strict';
import test from 'node:test';
import { plainTheme } from '@jackice/pi-ui';
import { agentDetailLines } from '../../src/ui/agent-detail-view.ts';
import { displayWidth } from '../../src/ui/format.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const longPath = 'docs/superpowers/plans/2026-12-09-neon-delivery-with-a-very-long-unbreakable-name.md';
const run: AgentRun = {
  runId: 'run-detail', attemptId: 'attempt-detail', agentId: 'implementation', task: `Read ${longPath} then implement.`,
  mode: 'foreground', state: 'succeeded', cwd: '/tmp/project', tools: ['read', 'bash'],
  queuedAt: 1, startedAt: 2, endedAt: 90002, output: '# Result\n\n- one\n- two',
  usage: { completeness: 'partial', input: 15996, output: 3795, modelRequests: 8 },
  cleanup: 'confirmed', revision: 1,
  observation: { sessionPath: '/tmp/child.jsonl', coverage: 'exact', startAnchor: 'root' },
};

test('[F3] details are collapsed by default and expandable', () => {
  const collapsed = agentDetailLines(plainTheme(), run, 60, { expanded: false }).join('\n');
  assert.match(collapsed, /TASK/);
  assert.match(collapsed, /EXECUTION/);
  assert.match(collapsed, /RESULT/);
  assert.match(collapsed, /Runtime details.*d expand/);
  assert.doesNotMatch(collapsed, /run-detail/);
  const expanded = agentDetailLines(plainTheme(), run, 60, { expanded: true }).join('\n');
  assert.match(expanded, /runId: run-detail/);
  assert.match(expanded, /sessionPath: \/tmp\/child\.jsonl/);
});

test('[F3] task/result wrap to width instead of truncating long tokens', () => {
  const lines = agentDetailLines(plainTheme(), run, 40, { expanded: false });
  assert.ok(lines.every((line) => displayWidth(line) <= 40));
  const text = lines.join('\n');
  assert.match(text.replace(/\n/gu, ''), /neon-delivery-with-a-very-long-unbreakable-name\.md/);
  assert.doesNotMatch(text, /docs\/su…/);
  assert.match(text, /one/);
  assert.match(text, /two/);
});

test('[UX07-Q23] state glyph and review verdict keep independent tones', () => {
  const tones: string[] = [];
  const theme = { fg: (tone: string, text: string) => { tones.push(tone); return text; }, bold: (text: string) => text };
  agentDetailLines(theme, run, 80, { expanded: false });
  assert.ok(tones.includes('success'), 'succeeded glyph uses success tone');
  assert.ok(tones.includes('warning'), 'unverified review uses warning tone');
  tones.length = 0;
  agentDetailLines(theme, { ...run, state: 'running', endedAt: undefined, verdict: 'fail' }, 80, { expanded: false });
  assert.ok(tones.includes('accent'), 'running glyph uses accent tone');
  assert.ok(tones.includes('error'), 'failed verdict uses error tone');
});
