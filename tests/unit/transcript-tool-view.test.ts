import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { displayWidth, plainTheme } from '@jackice/pi-ui';
import { projectTranscript, type TranscriptEntry } from '../../src/observation/attempt-transcript.ts';
import type { AttemptTranscriptReader, TranscriptPage } from '../../src/observation/attempt-transcript.ts';
import { renderTranscriptTool } from '../../src/ui/transcript-tool-view.ts';
import { showHub } from '../../src/ui/hub.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;

function fakeReader(entries: readonly TranscriptEntry[]): AttemptTranscriptReader {
  const page: TranscriptPage = { coverage: 'exact', live: 'not-live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 };
  // 测试边界：只实现 observer 需要的 load/loadOlder/dispose。
  return {
    load: async () => page,
    loadOlder: async () => page,
    dispose: () => {},
  } as unknown as AttemptTranscriptReader;
}

function tool(overrides: Partial<ToolEntry> = {}, withResult = true): ToolEntry {
  return {
    kind: 'tool', key: 'a1:tool:0', toolCallId: 'call-1', name: 'bash', status: 'complete',
    args: '{"command":"bun run test"}', ...(withResult ? { result: 'ok' } : {}), ...overrides,
  };
}

function assertBounded(lines: readonly string[], width: number): void {
  for (const line of lines) assert.ok(displayWidth(line) <= width, `${displayWidth(line)} > ${width}: ${line}`);
}

test('[O2-Q11] 同名并行工具按 key/result 独立成卡，ID 默认隐藏', () => {
  const first = renderTranscriptTool({ entry: tool({ key: 'a1:tool:0', toolCallId: 'call-1', result: 'FIRST_RESULT' }), expanded: false, theme: plainTheme(), width: 80 });
  const second = renderTranscriptTool({ entry: tool({ key: 'a1:tool:1', toolCallId: 'call-2', result: 'SECOND_RESULT' }), expanded: false, theme: plainTheme(), width: 80 });
  const left = first.join('\n');
  const right = second.join('\n');
  assert.doesNotMatch(left, /call-1|call-2/);
  assert.match(left, /FIRST_RESULT/);
  assert.doesNotMatch(left, /SECOND_RESULT/);
  assert.doesNotMatch(right, /call-1|call-2/);
  assert.match(right, /SECOND_RESULT/);
  assert.doesNotMatch(right, /FIRST_RESULT/);
});

test('[O2-Q11/Q12] 缺失结果不把状态当正文；展开显示完整正文', () => {
  const unavailable = renderTranscriptTool({ entry: tool({}, false), expanded: false, theme: plainTheme(), width: 80 }).join('\n');
  assert.match(unavailable, /result unavailable/);
  const running = renderTranscriptTool({ entry: tool({ status: 'running' }, false), expanded: false, theme: plainTheme(), width: 80 }).join('\n');
  assert.match(running, /no output recorded yet/);
  const rows = Array.from({ length: 12 }, (_, index) => `LINE_${index}_${'x'.repeat(30)}`);
  const collapsed = renderTranscriptTool({ entry: tool({ result: rows.join('\n') }), expanded: false, theme: plainTheme(), width: 60 }).join('\n');
  assert.match(collapsed, /more rows/);
  assert.doesNotMatch(collapsed, /LINE_11_/);
  const expanded = renderTranscriptTool({ entry: tool({ result: rows.join('\n') }), expanded: true, theme: plainTheme(), width: 60 }).join('\n');
  assert.match(expanded, /LINE_11_/);
});

test('[O2-Q12] 长命令/CJK/emoji/代码按真实宽度折行，不静默截断', () => {
  const payload = `START_MARKER ${'中文🙂'.repeat(80)} END_MARKER`;
  const lines = renderTranscriptTool({
    entry: tool({ args: `bash -lc '${payload}'`, result: payload }),
    expanded: true,
    theme: plainTheme(),
    width: 38,
  });
  assertBounded(lines, 38);
  const joined = lines.join('\n');
  assert.match(joined, /START_MARKER/);
  assert.match(joined, /END_MARKER/);
});

test('[O2-Q12] 32KiB/64KiB 上限有显式截断标记', () => {
  const big = '中'.repeat(30_000);
  const page = projectTranscript([
    { type: 'message', id: 'a1', parentId: null, message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: big } }] } },
    { type: 'message', id: 'r1', parentId: 'a1', message: { role: 'toolResult', toolCallId: 't1', toolName: 'bash', content: big } },
    { type: 'message', id: 'a2', parentId: 'r1', message: { role: 'assistant', content: big } },
  ]);
  const text = JSON.stringify(page.entries);
  assert.match(text, /truncated at 32768 bytes/);
  assert.match(text, /truncated at 65536 bytes/);
});

test('[O2-Q13] 0–240 列安全，ANSI/OSC/DCS/bidi 不进入渲染结果', () => {
  const malicious = tool({
    name: 'bash\u001b[31m',
    args: `\u001b]0;pwned\u0007\u001bPsecret\u001b\\\u202Eevil`,
    result: 'line\u001b[2J\u001b[31mred\u001b[0m \u202Eright-to-left\nnext',
  });
  for (const width of [0, 1, 20, 80, 120, 240]) {
    const lines = renderTranscriptTool({ entry: malicious, expanded: true, theme: plainTheme(), width });
    assertBounded(lines, Math.max(1, width));
    const joined = lines.join('\n');
    assert.doesNotMatch(joined, /\u001b/);
    assert.doesNotMatch(joined, /\u202E/);
    assert.doesNotMatch(joined, /pwned[\s\S]*\u0007/);
  }
});

test('[O2-Q13] Markdown 原始 HTML 只作为净化文本展示', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o2-md-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run: AgentRun = {
    runId: 'run-o2', attemptId: 'attempt-o2', agentId: 'worker', task: 't', mode: 'foreground', state: 'running',
    cwd: dir, tools: [], queuedAt: 1, startedAt: 2, usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1,
  };
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => typeof component) => {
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
    transcript: () => ({
      reader: fakeReader([
        { kind: 'assistant', key: 'a', text: '<script>alert(1)</script>\n\u202Ehidden', complete: true },
        tool({ key: 'tool-1', result: 'END_MARKER' }),
      ]),
    }),
  }, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  const rendered = component.render(100).join('\n');
  assert.doesNotMatch(rendered, /\u001b|\u202E/);
  assert.match(rendered, /script/);
  component.dispose?.();
});

test('[O2-Q13] 真实 read/write/edit/bash 记录可渲染且宽度有界', () => {
  const records = [
    { type: 'message', id: 'a1', parentId: null, message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'r', name: 'read', arguments: { path: 'src/中文文件.ts' } },
      { type: 'toolCall', id: 'w', name: 'write', arguments: { path: 'src/新文件.ts', text: '🙂' } },
      { type: 'toolCall', id: 'e', name: 'edit', arguments: { path: 'src/a.ts' } },
      { type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'bun run test' } },
    ] } },
    { type: 'message', id: 'r1', parentId: 'a1', message: { role: 'toolResult', toolCallId: 'r', toolName: 'read', content: 'export const x = 1;' } },
    { type: 'message', id: 'r2', parentId: 'r1', message: { role: 'toolResult', toolCallId: 'w', toolName: 'write', content: 'written' } },
    { type: 'message', id: 'r3', parentId: 'r2', message: { role: 'toolResult', toolCallId: 'e', toolName: 'edit', content: 'edited' } },
    { type: 'message', id: 'r4', parentId: 'r3', message: { role: 'toolResult', toolCallId: 'b', toolName: 'bash', content: 'ok', isError: false } },
  ];
  const page = projectTranscript(records);
  for (const entry of page.entries) {
    if (entry.kind !== 'tool') continue;
    const lines = renderTranscriptTool({ entry, expanded: true, theme: plainTheme(), width: 60 });
    assertBounded(lines, 60);
  }
  assert.equal(page.entries.filter((entry) => entry.kind === 'tool').length, 4);
});

test('[O2-Q12] 行数安全上限有显式提示', () => {
  const result = Array.from({ length: 25_000 }, () => '').join('\n');
  const lines = renderTranscriptTool({ entry: tool({ result }), expanded: true, theme: plainTheme(), width: 80 });
  assert.match(lines.join('\n'), /UI safety limit/);
});

test('[O2-Q12/Q13] 单工具选中后 Enter 展开，不影响其他工具', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o2-expand-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run: AgentRun = {
    runId: 'run-o2e', attemptId: 'attempt-o2e', agentId: 'worker', task: 't', mode: 'foreground', state: 'running',
    cwd: dir, tools: [], queuedAt: 1, startedAt: 2, usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1,
  };
  const firstResult = Array.from({ length: 12 }, (_, index) => `FIRST_${index}`).join('\n');
  const secondResult = Array.from({ length: 12 }, (_, index) => `SECOND_${index}`).join('\n');
  let component: { render(width: number): readonly string[]; handleInput?(data: string): void; dispose?(): void } | undefined;
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => typeof component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 60 } }, {}, undefined, () => {});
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
      reader: fakeReader([
        tool({ key: 'tool-a', toolCallId: 'call-a', result: firstResult }),
        tool({ key: 'tool-b', toolCallId: 'call-b', result: secondResult }),
      ]),
    }),
  }, { page: 'runs' });
  assert.ok(component);
  component.render(100);
  component.handleInput?.('t');
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  component.handleInput?.('\t');
  component.handleInput?.('\r');
  const rendered = component.render(100).join('\n');
  assert.match(rendered, /FIRST_11/);
  assert.doesNotMatch(rendered, /SECOND_11/);
  component.dispose?.();
});

test('[O2-Q11] toolCallId 不占折叠主行，展开后仍可诊断', () => {
  const entry = tool({ key: 'a1:tool:0', toolCallId: 'call-diagnostic-123', result: 'ok' });
  const collapsed = renderTranscriptTool({ entry, expanded: false, theme: plainTheme(), width: 80 }).join('\n');
  assert.doesNotMatch(collapsed, /call-diagnostic-123/);
  const expanded = renderTranscriptTool({ entry, expanded: true, theme: plainTheme(), width: 80 }).join('\n');
  assert.match(expanded, /call-diagnostic-123/);
});
