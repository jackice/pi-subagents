import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AttemptTranscriptReader, readAttemptTranscript, projectTranscript } from '../../src/observation/attempt-transcript.ts';

function message(id: string, role: string, content: unknown, extra: Record<string, unknown> = {}) {
  return { type: 'message', id, parentId: null, timestamp: '2026-01-01T00:00:00Z', message: { role, content, ...extra } };
}

const records = [
  { type: 'session', id: 's', timestamp: '2026-01-01T00:00:00Z', cwd: '/tmp' },
  message('u1', 'user', 'hello'),
  message('a1', 'assistant', [
    { type: 'text', text: 'checking' },
    { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.ts' } },
  ]),
  message('r1', 'toolResult', [{ type: 'text', text: 'file body' }], { toolCallId: 't1', toolName: 'read' }),
  message('a2', 'assistant', 'done'),
];

test('[H6] projects user/assistant/tool with ordered tool association', () => {
  const page = projectTranscript(records);
  assert.deepEqual(page.entries.map((entry) => entry.kind), ['user', 'assistant', 'tool', 'assistant']);
  const tool = page.entries[2]!;
  assert.equal(tool.kind, 'tool');
  if (tool.kind === 'tool') {
    assert.equal(tool.name, 'read');
    assert.equal(tool.status, 'complete');
    assert.match(tool.result ?? '', /file body/);
  }
  assert.equal(page.warnings.length, 0);
});

test('[H6] duplicate or missing tool ids never merge unrelated tools', () => {
  const page = projectTranscript([
    message('a1', 'assistant', [
      { type: 'toolCall', id: 'dup', name: 'read', arguments: {} },
      { type: 'toolCall', id: 'dup', name: 'bash', arguments: {} },
      { type: 'toolCall', name: 'grep', arguments: {} },
    ]),
    message('r1', 'toolResult', 'first', { toolCallId: 'dup', toolName: 'read' }),
    message('r2', 'toolResult', 'orphan', { toolCallId: 'missing', toolName: 'write' }),
  ]);
  const tools = page.entries.filter((entry) => entry.kind === 'tool');
  assert.equal(tools.length, 4);
  assert.equal(tools[0]?.kind === 'tool' ? tools[0].status : '', 'complete');
  assert.equal(tools[1]?.kind === 'tool' ? tools[1].status : '', 'running');
  assert.equal(tools[2]?.kind === 'tool' ? tools[2].toolCallId : '', undefined);
  assert.equal(tools[3]?.kind === 'tool' ? tools[3].status : '', 'unknown');
});

test('[H6] bounds records and keeps the newest entries', () => {
  const many = Array.from({ length: 10 }, (_, index) => message(`m${index}`, 'user', `text ${index}`));
  const page = projectTranscript(many, 3);
  assert.equal(page.entries.length, 3);
  assert.equal(page.truncated, true);
  assert.match(page.warnings[0] ?? '', /last 3/);
  assert.equal(page.entries[2]?.kind === 'user' ? page.entries[2].text : '', 'text 9');
});

test('[H6] reads a bounded tail and reports malformed lines', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  await writeFile(file, [...records.map((row) => JSON.stringify(row)), '{bad'].join('\n') + '\n');
  const page = await readAttemptTranscript({ sessionPath: file, agentDir: dir, limitRecords: 2, sessionOnly: true });
  assert.equal(page.coverage, 'session-only');
  assert.equal(page.entries.length, 2);
  assert.equal(page.truncated, true);
  assert.ok(page.warnings.some((warning) => warning.includes('malformed')));
});

test('[H6] rejects transcripts outside the child session root and symlinks', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'outside-'));
  t.after(() => Promise.all([rm(dir, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const outsideFile = path.join(outside, 'x.jsonl');
  await writeFile(outsideFile, JSON.stringify(records[1]) + '\n');
  const link = path.join(sessions, 'link.jsonl');
  await symlink(outsideFile, link);

  const escaped = await readAttemptTranscript({ sessionPath: outsideFile, agentDir: dir });
  assert.equal(escaped.coverage, 'unavailable');
  const linked = await readAttemptTranscript({ sessionPath: link, agentDir: dir });
  assert.equal(linked.coverage, 'unavailable');
});

test('[H6] reader caches unchanged files and loads older bounded pages', async (t) => {
  const { AttemptTranscriptReader } = await import('../../src/observation/attempt-transcript.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  const lines = Array.from({ length: 6 }, (_, index) => JSON.stringify(message(`m${index}`, 'user', `text ${index}`)));
  await writeFile(file, lines.join('\n') + '\n');
  const reader = new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, limitRecords: 2, maxBytes: 200, sessionOnly: true });
  const first = await reader.load();
  const again = await reader.load();
  assert.equal(first, again, 'unchanged source reuses the page object');
  const firstLast = first.entries.at(-1);
  assert.equal(firstLast?.kind === 'user' || firstLast?.kind === 'assistant' ? firstLast.text : '', 'text 5');
  const older = await reader.loadOlder();
  assert.ok(older.entries.length > first.entries.length);
  const olderLast = older.entries.at(-1);
  assert.equal(olderLast?.kind === 'user' || olderLast?.kind === 'assistant' ? olderLast.text : '', 'text 5');
  reader.dispose();
});

test('[H6] 50k record fixture stays bounded and fast', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'large.jsonl');
  const lines: string[] = [];
  for (let index = 0; index < 50_000; index += 1) lines.push(JSON.stringify(message(`m${index}`, 'user', `record ${index}`)));
  await writeFile(file, lines.join('\n') + '\n');
  const started = performance.now();
  const page = await readAttemptTranscript({ sessionPath: file, agentDir: dir, limitRecords: 240, sessionOnly: true });
  const elapsed = performance.now() - started;
  assert.equal(page.entries.length, 240);
  assert.equal(page.truncated, true);
  assert.ok(elapsed < 2_000, `reader took ${elapsed.toFixed(0)}ms`);
});

test('[H6] attempt anchors exclude earlier and later resume messages', () => {
  const entry = (id: string, parentId: string | null, role: string, text: string) => ({
    type: 'message', id, parentId, timestamp: 'x', message: { role, content: text },
  });
  const records = [
    entry('u1', null, 'user', 'A question'),
    entry('a1', 'u1', 'assistant', 'A answer'),
    entry('u2', 'a1', 'user', 'B question'),
    entry('a2', 'u2', 'assistant', 'B answer'),
  ];
  const page = projectTranscript(records, 20, 'a1', 'a2');
  assert.deepEqual(page.entries.map((value) => value.kind === 'user' || value.kind === 'assistant' ? value.text : ''), ['B question', 'B answer']);
  const first = projectTranscript(records, 20, undefined, 'a1');
  assert.ok(first.entries.some((value) => value.kind === 'user' && value.text === 'A question'));
});

test('[H6] rejects symlinks inside the session root and malformed null content', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const target = path.join(sessions, 'target.jsonl');
  await writeFile(target, JSON.stringify(message('u1', 'user', 'ok')) + '\n');
  const link = path.join(sessions, 'inside-link.jsonl');
  await symlink(target, link);
  const linked = await readAttemptTranscript({ sessionPath: link, agentDir: dir });
  assert.equal(linked.coverage, 'unavailable');

  const malformed = path.join(sessions, 'malformed.jsonl');
  await writeFile(malformed, [
    JSON.stringify({ type: 'message', id: 'n1', parentId: null, timestamp: 'x', message: null }),
    JSON.stringify({ type: 'message', id: 'n2', parentId: null, timestamp: 'x', message: { role: 'assistant', content: [null, { type: 'text', text: 'safe' }] } }),
  ].join('\n'));
  const page = await readAttemptTranscript({ sessionPath: malformed, agentDir: dir, sessionOnly: true });
  assert.equal(page.coverage, 'session-only');
  assert.ok(page.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'safe'));
});


test('[F02-Q19] rebinding during an in-flight load does not cache stale anchors', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-rebind-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  await writeFile(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const chain = [
    { type: 'session', id: 's', timestamp: '2026-01-01T00:00:00Z', cwd: '/tmp' },
    message('a1', 'assistant', 'checking'),
    { type: 'message', id: 'a2', parentId: 'a1', timestamp: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: 'done' } },
  ];
  await writeFile(file, chain.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const reader = new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, limitRecords: 20 });
  const pending = reader.load();
  reader.updateOptions({ sessionPath: file, agentDir: dir, startAnchor: 'a1', limitRecords: 20, bindingRevision: 2 });
  const page = await pending;
  const assistant = page.entries.filter((entry) => entry.kind === 'assistant').map((entry) => entry.kind === 'assistant' ? entry.text : '').join('\n');
  assert.doesNotMatch(assistant, /checking/);
  assert.match(assistant, /done/);
});

test('[DR-10] older attempt remains readable after a later branch grows far beyond the tail window', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcript-dr10-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  const row = (value: unknown) => JSON.stringify(value);
  const lines: string[] = [
    row({ type: 'session', id: 'sess', timestamp: '2026-01-01T00:00:00Z', cwd: '/tmp' }),
    row({ type: 'message', id: 'pre', parentId: null, message: { role: 'user', content: 'start' } }),
    row({ type: 'message', id: 'a1', parentId: 'pre', message: { role: 'assistant', content: 'A_ONE' } }),
    row({ type: 'message', id: 'a2', parentId: 'a1', message: { role: 'assistant', content: 'A_TWO' } }),
  ];
  // 同一 native session 后来追加的分支记录，远大于尾部窗口
  const huge = 'B'.repeat(512 * 1024);
  for (let index = 0; index < 6; index += 1) {
    lines.push(row({ type: 'message', id: `b${index}`, parentId: index === 0 ? 'a2' : `b${index - 1}`, message: { role: 'assistant', content: `${index}:${huge}` } }));
  }
  await writeFile(file, `${lines.join('\n')}\n`, 'utf8');
  const page = await readAttemptTranscript({
    sessionPath: file, agentDir: dir, startAnchor: 'pre', endAnchor: 'a2', nativeSessionId: 'sess',
    maxBytes: 64 * 1024,
  });
  assert.equal(page.coverage, 'exact', JSON.stringify(page.warnings));
  assert.deepEqual(page.entries.map((entry) => entry.kind === 'assistant' ? entry.text : ''), ['A_ONE', 'A_TWO']);
  assert.equal(page.completeness, 'exact');
});
