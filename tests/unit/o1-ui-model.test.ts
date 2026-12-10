import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { plainTheme } from '@jackice/pi-ui';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import type { AttemptTranscriptReader } from '../../src/observation/attempt-transcript.ts';
import { agentDetailLines } from '../../src/ui/agent-detail-view.ts';
import { showHub } from '../../src/ui/hub.ts';
import { createTaskCardRenderers, toolCardLines } from '../../src/ui/tool-card.ts';

const modelInfo = {
  configured: { model: 'openai/configured', thinking: 'medium' },
  resolved: { provider: 'openai', modelId: 'actual-model', thinkingLevel: 'high' },
  observed: { provider: 'openai', modelId: 'actual-model' },
};

function runFixture(dir: string, overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: 'run-ui', attemptId: 'attempt-ui', agentId: 'worker', task: 'inspect', mode: 'foreground',
    state: 'succeeded', cwd: dir, tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3000, output: 'RESULT',
    usage: { completeness: 'partial', input: 100, output: 20 }, cleanup: 'confirmed', revision: 2,
    modelInfo, ...overrides,
  };
}

test('[O1-Q09] Overview 显示模型摘要与来源明细', () => {
  const run = runFixture('/tmp');
  const collapsed = agentDetailLines(plainTheme(), run, 100, { expanded: false }).join('\n');
  assert.match(collapsed, /Model: openai\/actual-model · high/);
  const expanded = agentDetailLines(plainTheme(), run, 100, { expanded: true }).join('\n');
  assert.match(expanded, /Configured: openai\/configured · thinking medium/);
  assert.match(expanded, /Resolved: openai\/actual-model · thinking high/);
  assert.match(expanded, /Observed: openai\/actual-model/);
});

test('[O1-Q09] Task Card 与工具结果展示真实模型，不显示 unknown 占位', () => {
  const details = {
    goal: 'inspect',
    mode: 'foreground',
    items: [{
      index: 0,
      agentId: 'worker',
      ref: { runId: 'run-ui', attemptId: 'attempt-ui' },
      outcome: {
        kind: 'terminal',
        result: {
          runId: 'run-ui', attemptId: 'attempt-ui', state: 'succeeded',
          usage: { completeness: 'partial', input: 100, output: 20 },
          modelInfo,
        },
      },
    }],
  };
  const renderers = createTaskCardRenderers();
  const component = renderers.renderResult(
    { details },
    { expanded: false, isPartial: false },
    undefined as never,
    { state: {}, outputPad: 1 },
  );
  const card = component.render(100).join('\n');
  assert.match(card, /openai\/actual-model · high/);
  const run = runFixture('/tmp');
  assert.match(toolCardLines({ details: run }, false).join('\n'), /model: openai\/actual-model · high/);
});

test('[O1-Q09] Runs/Overview 的模型文字来自同一 attempt 的 modelInfo', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o1-ui-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = runFixture(dir, { state: 'running', endedAt: undefined });
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => typeof component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 40 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [run],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => run,
    settings: { sort: 'time', colors: {} },
  }, { page: 'runs' });
  assert.ok(component);
  assert.match(component.render(120).join('\n'), /openai\/actual-model · high/);
  component.handleInput?.('\r');
  assert.match(component.render(120).join('\n'), /Model: openai\/actual-model · high/);
  component.dispose?.();
});

test('[O1-Q09] Transcript 头显示同一 attempt 的模型摘要', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o1-transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = runFixture(dir);
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => typeof component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 40 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [run],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => run,
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      // 测试边界：只实现 observer 需要的 load/loadOlder/dispose。
      reader: {
        load: async () => ({
          coverage: 'exact', live: 'not-live', entries: [{ kind: 'assistant', key: 'a', text: 'done', complete: true }],
          warnings: [], truncated: false, revision: 1, sourceBytes: 1,
        }),
        loadOlder: async () => ({
          coverage: 'exact', live: 'not-live', entries: [], warnings: [], truncated: false, revision: 1, sourceBytes: 1,
        }),
        dispose: () => {},
      } as unknown as AttemptTranscriptReader,
    }),
  }, { page: 'runs' });
  assert.ok(component);
  component.render(120);
  component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.match(component.render(120).join('\n'), /Model: openai\/actual-model · high/);
  component.dispose?.();
});

test('[O1-Q09] legacy 记录无 modelInfo 时显示 unknown，不按当前配置回填', () => {
  const legacy = runFixture('/tmp', { modelInfo: undefined, agentId: 'worker' });
  const lines = agentDetailLines(plainTheme(), legacy, 100, { expanded: true }).join('\n');
  assert.match(lines, /Model: unknown/);
  assert.match(lines, /Configured: —/);
  assert.match(lines, /Resolved: —/);
  assert.doesNotMatch(lines, /openai\/configured/);
});
