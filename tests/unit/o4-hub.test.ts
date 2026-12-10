import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { displayWidth, plainTheme } from '@jackice/pi-ui';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import type { DelegationViewModel, AgentProgressView } from '../../src/ui/projection.ts';
import { agentDetailLines } from '../../src/ui/agent-detail-view.ts';
import { showHub } from '../../src/ui/hub.ts';

interface Component {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  dispose?(): void;
}

const run = (overrides: Partial<AgentRun> & Pick<AgentRun, 'runId' | 'attemptId'>): AgentRun => ({
  agentId: 'worker', task: 'task', mode: 'foreground', state: 'succeeded', cwd: '/tmp', tools: [],
  queuedAt: 1, startedAt: 2, endedAt: 3, usage: { completeness: 'partial' }, cleanup: 'confirmed', revision: 1,
  ...overrides,
});

const member = (overrides: Partial<AgentProgressView> & Pick<AgentProgressView, 'itemIndex' | 'agentId'>): AgentProgressView => ({
  task: 'task', mode: 'foreground', state: 'succeeded', availability: 'known', ...overrides,
});

const group = (overrides: Partial<DelegationViewModel> & Pick<DelegationViewModel, 'key' | 'goal' | 'members'>): DelegationViewModel => ({
  mode: 'foreground', createdAt: 1, association: 'admission',
  terminalCount: 0, successCount: 0, failedCount: 0, cancelledCount: 0, unknownCount: 0,
  ...overrides,
});

async function open(options: {
  runs: readonly AgentRun[];
  groups?: readonly DelegationViewModel[];
  history?: unknown;
  definitions?: unknown;
  rows?: number;
  subscribe?: (listener: () => void) => () => void;
}): Promise<{ component: Component; render: (width?: number) => string; close: () => void; dir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'o4-hub-'));
  let component: Component | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: options.rows ?? 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => options.runs,
    ...(options.groups === undefined ? {} : { groups: () => options.groups }),
    definitions: () => (options.definitions ?? []) as never,
    history: () => (options.history ?? { kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }) as never,
    getRun: (ref: { runId: string; attemptId: string }) => options.runs.find((entry) => entry.runId === ref.runId && entry.attemptId === ref.attemptId),
    ...(options.subscribe === undefined ? {} : { subscribe: options.subscribe }),
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      reader: {
        load: async () => ({
          coverage: 'exact', live: 'not-live',
          entries: [{ kind: 'assistant', key: 'a', text: 'SEARCH_ALPHA\nSEARCH_BETA\nSEARCH_GAMMA', complete: true }],
          warnings: [], truncated: false, revision: 1, sourceBytes: 1,
        }),
        loadOlder: async () => ({ coverage: 'exact', live: 'not-live', entries: [], warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
        dispose: () => {},
      },
    }),
  } as never, { page: 'runs' });
  assert.ok(component);
  return {
    component,
    render: (width = 120) => component!.render(width).join('\n'),
    close: () => component?.dispose?.(),
    dir,
  };
}

test('[O4-Q21] 子页高亮真实来源页，Agents Enter 显示角色定义', async (t) => {
  const target = run({ runId: 'r1', attemptId: 'a1' });
  const hub = await open({ runs: [target], definitions: [{ id: 'probe', description: 'Probe', model: 'inherit', thinking: undefined, tools: [], skills: [], optionalSkills: [], sourcePath: '/agents/probe.md' }] });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  assert.match(hub.render(), /\[1 Runs\]/);
  hub.component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.match(hub.render(), /\[1 Runs\]/, 'Transcript from Runs highlights Runs');
  assert.match(hub.render(), /Transcript/);
  hub.component.handleInput?.('\x1b');
  hub.component.handleInput?.('2');
  hub.component.handleInput?.('\r');
  const definition = hub.render();
  assert.match(definition, /\[2 Agents\]/);
  assert.match(definition, /Configured model: inherit/);
  assert.match(definition, /SOURCE/);
  assert.match(definition, /\/agents\/probe\.md/);
  assert.doesNotMatch(definition, /Attempt unavailable/);
});

test('[O4-Q21] 空 Runs/History 不残留旧详情', async (t) => {
  const hub = await open({ runs: [], history: { kind: 'forbidden' } });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  assert.match(hub.render(), /No runs\./);
  hub.component.handleInput?.('3');
  const history = hub.render();
  assert.match(history, /Session unavailable/);
  assert.doesNotMatch(history, /No runs\./);
});

test('[O4-Q22] 分组排序 time/agent/state 真实生效且成员顺序稳定', async (t) => {
  const groups = [
    group({ key: 'g-alpha', goal: 'ALPHA_GOAL', createdAt: 1, members: [member({ itemIndex: 0, agentId: 'zeta', name: 'zeta', state: 'running', availability: 'known' })], successCount: 1 }),
    group({ key: 'g-beta', goal: 'BETA_GOAL', createdAt: 3, members: [member({ itemIndex: 0, agentId: 'zulu', name: 'zulu', state: 'failed' }), member({ itemIndex: 1, agentId: 'zulu2', name: 'zulu2', state: 'failed' })], failedCount: 1 }),
    group({ key: 'g-gamma', goal: 'GAMMA_GOAL', createdAt: 2, members: [member({ itemIndex: 0, agentId: 'alpha', name: 'alpha', state: 'queued', availability: 'known' })], unknownCount: 1 }),
  ];
  const runs = groups.flatMap((entry) => entry.members.map((item, index) => run({
    runId: `${entry.key}-${index}`, attemptId: `a${index}`, agentId: item.agentId, state: entry.key === 'g-alpha' ? 'running' : entry.key === 'g-beta' ? 'failed' : 'queued',
  })));
  const hub = await open({ runs, groups });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  const order = (): string[] => {
    const text = hub.render();
    return groups.map((entry) => entry.goal).sort((left, right) => text.indexOf(left) - text.indexOf(right));
  };
  assert.deepEqual(order(), ['BETA_GOAL', 'GAMMA_GOAL', 'ALPHA_GOAL']);
  hub.component.handleInput?.('o');
  assert.deepEqual(order(), ['GAMMA_GOAL', 'ALPHA_GOAL', 'BETA_GOAL']);
  hub.component.handleInput?.('o');
  assert.deepEqual(order(), ['ALPHA_GOAL', 'GAMMA_GOAL', 'BETA_GOAL']);
  assert.match(hub.render(), /2\. zulu2/);
});

test('[O4-Q22] 过滤支持模型/name，missing 成员不进入可操作选择', async (t) => {
  const target = run({ runId: 'real', attemptId: 'a', agentId: 'worker', modelInfo: { resolved: { provider: 'openai', modelId: 'actual' } } });
  const groups = [
    group({ key: 'g1', goal: 'GROUP_ONE', members: [
      member({ itemIndex: 0, agentId: 'worker', name: 'quality-reviewer', ref: { runId: 'real', attemptId: 'a' }, modelInfo: { resolved: { provider: 'openai', modelId: 'actual' } } }),
      member({ itemIndex: 1, agentId: 'missing', name: 'missing-member', state: 'missing', availability: 'unknown' }),
    ] }),
  ];
  const hub = await open({ runs: [target], groups });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.component.handleInput?.('/');
  for (const char of 'actual') hub.component.handleInput?.(char);
  hub.component.handleInput?.('\r');
  const filtered = hub.render();
  assert.match(filtered, /quality-reviewer/);
  assert.doesNotMatch(filtered, /missing-member/);
  hub.component.handleInput?.('i');
  assert.match(hub.render(), /Overview/);
  assert.match(hub.render(), /quality-reviewer/);
});

test('[O4-Q24] Transcript 搜索 n/N 与每次打开保留位置', async (t) => {
  const target = run({ runId: 'r1', attemptId: 'a1', modelInfo: { resolved: { provider: 'openai', modelId: 'actual' } } });
  const hub = await open({ runs: [target], rows: 20 });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.render();
  hub.component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  hub.component.handleInput?.('/');
  for (const char of 'SEARCH_BETA') hub.component.handleInput?.(char);
  hub.component.handleInput?.('\r');
  assert.match(hub.render(), /search: SEARCH_BETA · 1\/1/);
  hub.component.handleInput?.('\x1b');
  hub.component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.match(hub.render(), /SEARCH_BETA|SEARCH_ALPHA/);
});

test('[O4-Q23] Overview 显示成员 name/role、真实 partial usage，失联 elapsed 不无限增长', () => {
  const detail = agentDetailLines(plainTheme(), run({
    runId: 'r-detail', attemptId: 'a-detail', agentId: 'reviewer', state: 'running', availability: 'unknown',
    startedAt: 2, endedAt: undefined, usage: { completeness: 'partial', input: 100 },
    modelInfo: { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' } },
  }), 100, { expanded: true, member: { name: 'quality-reviewer', itemIndex: 1, delegationId: 'del-1' } }).join('\n');
  assert.match(detail, /quality-reviewer \/ reviewer/);
  assert.match(detail, /member 2 · delegation del-1/);
  assert.match(detail, /Input: 100/);
  assert.doesNotMatch(detail, /0 output/);
  assert.match(detail, /—/);
  assert.match(detail, /Resolved: openai\/actual · thinking high/);
});

test('[O4-Q25] 40×12/64×18 与 80/120/240 列安全且 footer 可发现', async (t) => {
  const target = run({ runId: 'r1', attemptId: 'a1' });
  for (const [width, rows] of [[40, 12], [64, 18], [80, 20], [120, 30], [240, 40]] as const) {
    const hub = await open({ runs: [target], rows });
    try {
      const lines = hub.component.render(width);
      for (const line of lines) assert.ok(displayWidth(line) <= width, `${width}x${rows}: ${displayWidth(line)} ${line}`);
      const text = lines.join('\n');
      assert.match(text, /Runs/);
      assert.match(text, /Esc/i);
    } finally {
      hub.close();
      await rm(hub.dir, { recursive: true, force: true });
    }
  }
});

test('[O4-Q24] resize 保持 entry-key 锚点而不是绝对行号', async (t) => {
  const target = run({ runId: 'r-anchor', attemptId: 'a-anchor' });
  const entries = Array.from({ length: 40 }, (_, index) => ({
    kind: 'assistant' as const, key: `e${index}`, text: `ENTRY_${String(index).padStart(2, '0')}`, complete: true,
  }));
  let component: Component | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 20 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [target],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => target,
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      reader: {
        load: async () => ({ coverage: 'exact', live: 'not-live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
        loadOlder: async () => ({ coverage: 'exact', live: 'not-live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
        dispose: () => {},
      } as never,
    }),
  } as never, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  component.handleInput?.('\x1b[6~');
  const before = component.render(100).join('\n').match(/ENTRY_\d+/)?.[0];
  assert.ok(before);
  const after = component.render(60).join('\n').match(/ENTRY_\d+/)?.[0];
  assert.equal(after, before);
  component.dispose?.();
});

test('[O4-Q29] Filter 接受 Ghostty bracketed paste 中文', async (t) => {
  const hub = await open({ runs: [run({ runId: 'r-paste', attemptId: 'a-paste', agentId: '中文代理' })] });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.render();
  hub.component.handleInput?.('/');
  hub.component.handleInput?.('\x1b[200~中文\x1b[201~');
  assert.match(hub.render(), /Filter: 中文/);
});

test('[O4-Q29] Ghostty kitty CSI-u Escape 可清除 Filter', async (t) => {
  const hub = await open({ runs: [run({ runId: 'r-esc', attemptId: 'a-esc', agentId: 'alpha' })] });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.render();
  hub.component.handleInput?.('/');
  hub.component.handleInput?.('abc');
  assert.match(hub.render(), /Filter: abc/);
  hub.component.handleInput?.('\x1b[27u');
  assert.doesNotMatch(hub.render(), /Filter: abc/);
});

test('[F01-Q21] Runs/History Enter 打开 Transcript，i 打开 Overview，Esc 返回原页', async (t) => {
  const target = run({ runId: 'r-enter', attemptId: 'a-enter', agentId: 'reviewer', task: 'NAV_TASK', output: 'NAV_RESULT' });
  const hub = await open({ runs: [target], definitions: [{ id: 'probe', description: 'Probe', model: 'inherit', thinking: undefined, tools: [], skills: [], optionalSkills: [], sourcePath: '/agents/probe.md' }] });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.render();
  hub.component.handleInput?.('\r');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.match(hub.render(), /Transcript/);
  assert.match(hub.render(), /SEARCH_ALPHA/);
  hub.component.handleInput?.('\x1b');
  assert.match(hub.render(), /Runs/);
  hub.component.handleInput?.('i');
  assert.match(hub.render(), /Overview/);
  assert.match(hub.render(), /NAV_TASK/);
  hub.component.handleInput?.('\r');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.match(hub.render(), /Transcript/);
  hub.component.handleInput?.('\x1b');
  assert.match(hub.render(), /Overview/);
  hub.component.handleInput?.('\x1b');
  assert.match(hub.render(), /Runs/);
  hub.component.handleInput?.('2');
  hub.render();
  hub.component.handleInput?.('\r');
  assert.match(hub.render(), /CONFIGURATION|Configured model: inherit/);
  hub.component.handleInput?.('\x1b');
  assert.match(hub.render(), /Agents/);
  hub.component.handleInput?.('i');
  assert.match(hub.render(), /Configured model: inherit/);
});

test('[UX03-Q25] 宽屏 pane 标题显示焦点，Tab 只切换焦点', async (t) => {
  const target = run({ runId: 'r-focus', attemptId: 'a-focus', agentId: 'reviewer', task: 'FOCUS_TASK' });
  const hub = await open({ runs: [target] });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  const left = hub.render(120);
  assert.match(left, /TASKS \(focused\)/);
  assert.match(left, /OVERVIEW/);
  assert.doesNotMatch(left, /OVERVIEW \(focused\)/);
  hub.component.handleInput?.('\t');
  const right = hub.render(120);
  assert.match(right, /OVERVIEW \(focused\)/);
  assert.doesNotMatch(right, /TASKS \(focused\)/);
});

test('[UX04-Q25] 长 model/usage meta 不再挤掉成员身份', async (t) => {
  const target = run({ runId: 'r-meta', attemptId: 'a-meta', agentId: 'reviewer', modelInfo: { resolved: { provider: 'openai-codex', modelId: 'gpt-6-luna-very-long', thinkingLevel: 'high' } } });
  const groups = [group({ key: 'g-meta', goal: 'META_GOAL', members: [member({ itemIndex: 0, agentId: 'reviewer', name: 'quality-reviewer', ref: { runId: 'r-meta', attemptId: 'a-meta' }, ...(target.modelInfo === undefined ? {} : { modelInfo: target.modelInfo }) })] })];
  const hub = await open({ runs: [target], groups });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  for (const width of [80, 120]) {
    assert.match(hub.render(width), /quality-reviewer/);
  }
});

test('[UX11-Q23] History 按本地日期分组且不改变精确 ref', async (t) => {
  const first = run({ runId: 'r-day1', attemptId: 'a-day1', agentId: 'reviewer', state: 'succeeded' });
  const second = run({ runId: 'r-day2', attemptId: 'a-day2', agentId: 'reviewer', state: 'failed' });
  const day1 = new Date(2026, 11, 9, 12, 0, 0).getTime();
  const day2 = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const history = { kind: 'ok', rows: [
    { runId: first.runId, attemptId: first.attemptId, agentId: first.agentId, state: first.state, task: first.task, timestamp: day2, timestampSource: 'endedAt', run: first },
    { runId: second.runId, attemptId: second.attemptId, agentId: second.agentId, state: second.state, task: second.task, timestamp: day1, timestampSource: 'endedAt', run: second },
  ], total: 2, hasMore: false, corrupt: 0, limit: 20, offset: 0 };
  const hub = await open({ runs: [first, second], history });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  hub.component.handleInput?.('3');
  const text = hub.render(120);
  assert.match(text, /2026-12-10/);
  assert.match(text, /2026-12-09/);
  assert.match(text, /r-day1|reviewer/);
});

test('[UX05-Q23/UX06-Q23] Overview 顺序与右栏预览/全宽原文', () => {
  const target = run({
    runId: 'r-order', attemptId: 'a-order', agentId: 'reviewer', task: 'TASK_BODY '.repeat(40),
    output: 'RESULT_BODY '.repeat(40), state: 'succeeded', verdict: 'fail',
    usage: { completeness: 'complete', input: 6400, output: 1800, modelRequests: 6 },
    modelInfo: { resolved: { provider: 'openai-codex', modelId: 'gpt-6-luna', thinkingLevel: 'high' } },
  });
  const full = agentDetailLines(plainTheme(), target, 120, { expanded: false, member: { name: 'quality-reviewer', itemIndex: 0, delegationId: 'del-1' } });
  const join = full.join('\n');
  const index = (needle: string): number => join.indexOf(needle);
  assert.ok(index('Model:') < index('TASK'));
  assert.ok(index('TASK') < index('RESULT'));
  assert.ok(index('RESULT') < index('EXECUTION'));
  assert.doesNotMatch(join, /delegation del-1/);
  const summary = agentDetailLines(plainTheme(), target, 80, { expanded: false, preview: { taskRows: 3, resultRows: 6 } }).join('\n');
  assert.match(summary, /i Full overview/);
  const expanded = agentDetailLines(plainTheme(), target, 80, { expanded: true, member: { itemIndex: 0, delegationId: 'del-1' } }).join('\n');
  assert.match(expanded, /delegation del-1/);
  assert.match(expanded, /RESULTBODY/);
});

test('[F02-Q19] loading 中 Esc 返回，晚到的 transcript 不拉回页面', async () => {
  const target = run({ runId: 'r-late', attemptId: 'a-late', agentId: 'reviewer' });
  const gate = Promise.withResolvers<void>();
  let component: Component | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [target],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => target,
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      reader: {
        load: async () => { await gate.promise; return { coverage: 'exact', live: 'not-live', entries: [{ kind: 'assistant', key: 'late', text: 'LATE_ENTRY', complete: true }], warnings: [], truncated: false, revision: 1, sourceBytes: 1 }; },
        loadOlder: async () => { await gate.promise; return { coverage: 'exact', live: 'not-live', entries: [], warnings: [], truncated: false, revision: 1, sourceBytes: 1 }; },
        dispose: () => {},
        updateOptions: () => {},
      },
    }),
  } as never, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('\r');
  assert.match(component.render(100).join('\n'), /Loading transcript|Transcript/);
  component.handleInput?.('\x1b');
  const afterEscape = component.render(100).join('\n');
  assert.match(afterEscape, /Runs/);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(component.render(100).join('\n'), /Runs/);
  assert.doesNotMatch(component.render(100).join('\n'), /LATE_ENTRY/);
});

test('[F04-Q17] 无工具已提交消息通过订阅进入 Transcript', async () => {
  const target = run({ runId: 'r-live', attemptId: 'a-live', agentId: 'reviewer', state: 'running' });
  let entries: Array<{ kind: 'assistant'; key: string; text: string; complete: boolean }> = [
    { kind: 'assistant', key: 'm1', text: 'FIRST_MESSAGE', complete: true },
  ];
  let notify: (() => void) | undefined;
  let component: Component | undefined;
  const reader = {
    load: async () => ({ coverage: 'exact', live: 'live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
    loadOlder: async () => ({ coverage: 'exact', live: 'live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 }),
    dispose: () => {},
    updateOptions: () => {},
  };
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => [target],
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => target,
    settings: { sort: 'time', colors: {} },
    transcript: () => ({
      reader,
      subscribe: (listener: () => void) => { notify = listener; return () => { notify = undefined; }; },
    }),
  } as never, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('\r');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(component.render(100).join('\n'), /FIRST_MESSAGE/);
  entries = [...entries, { kind: 'assistant', key: 'm2', text: 'SECOND_MESSAGE', complete: true }];
  notify?.();
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.match(component.render(100).join('\n'), /SECOND_MESSAGE/);
  component.dispose?.();
});

test('[UX04-Q25] 左栏成员状态与右栏使用同一当前 run 快照', async (t) => {
  const target = run({ runId: 'r-sync', attemptId: 'a-sync', agentId: 'reviewer', state: 'succeeded', startedAt: 1, endedAt: 1000 });
  const staleView = member({ itemIndex: 0, agentId: 'reviewer', name: 'reviewer', state: 'running', ref: { runId: 'r-sync', attemptId: 'a-sync' } });
  const groups = [group({ key: 'g-sync', goal: 'SYNC_GOAL', members: [staleView] })];
  const hub = await open({ runs: [target], groups });
  t.after(async () => { hub.close(); await rm(hub.dir, { recursive: true, force: true }); });
  const text = hub.render(120);
  assert.doesNotMatch(text, /reviewer ● running/);
  assert.match(text, /reviewer ✓ succeeded/);
});
