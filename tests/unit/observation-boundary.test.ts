import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AttemptTranscriptReader, readAttemptTranscript } from '../../src/observation/attempt-transcript.ts';
import { readObservationFile } from '../../src/observation/observation-file.ts';

function entry(id: string | undefined, parentId: string | null, role: string, text: string): Record<string, unknown> {
  return { type: 'message', ...(id === undefined ? {} : { id }), parentId, timestamp: 'x', message: { role, content: text } };
}

const header = (id: string) => ({ type: 'session', id, parentId: null, timestamp: 'x', cwd: '/tmp' });

async function fixture(records: readonly unknown[]): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'o3-transcript-'));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  await writeFile(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  return { dir, file };
}

function texts(page: { entries: readonly { kind: string; text?: string }[] }): string[] {
  return page.entries.flatMap((item) => item.kind === 'user' || item.kind === 'assistant' ? [item.text ?? ''] : []);
}

test('[O3-Q14] startAnchor 三态：未知不可读，genesis 需要显式证明与 header', async (t) => {
  const records = [header('native-1'), entry('u1', null, 'user', 'A'), entry('a1', 'u1', 'assistant', 'B')];
  const { dir, file } = await fixture(records);
  t.after(() => rm(dir, { recursive: true, force: true }));

  const unknown = await readAttemptTranscript({ sessionPath: file, agentDir: dir });
  assert.equal(unknown.coverage, 'unavailable');
  assert.equal(unknown.entries.length, 0);

  const unproven = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: null });
  assert.equal(unproven.coverage, 'unavailable');

  const genesis = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: null, genesis: true, nativeSessionId: 'native-1' });
  assert.equal(genesis.coverage, 'exact');
  assert.equal(genesis.completeness, 'exact');
  assert.deepEqual(texts(genesis), ['A', 'B']);

  const mismatch = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: null, genesis: true, nativeSessionId: 'other' });
  assert.equal(mismatch.coverage, 'unavailable');
});

test('[O3-Q14] resume A/B、兄弟分支、end==start 与 compaction 路径只取已证明分支', async (t) => {
  const records = [
    header('native-2'),
    entry('u1', null, 'user', 'A question'),
    entry('a1', 'u1', 'assistant', 'A answer'),
    entry('u2', 'a1', 'user', 'B question'),
    entry('a2', 'u2', 'assistant', 'B answer'),
    entry('b1', 'a1', 'assistant', 'sibling one'),
    entry('b2', 'a1', 'assistant', 'sibling two'),
    { type: 'compaction', id: 'c1', parentId: 'a2', timestamp: 'x' },
    entry('a3', 'c1', 'assistant', 'after compaction'),
  ];
  const { dir, file } = await fixture(records);
  t.after(() => rm(dir, { recursive: true, force: true }));

  const resume = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: 'a1', endAnchor: 'a2', nativeSessionId: 'native-2' });
  assert.equal(resume.coverage, 'exact');
  assert.deepEqual(texts(resume), ['B question', 'B answer']);

  const sibling = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: 'a1', endAnchor: 'b2', nativeSessionId: 'native-2' });
  assert.deepEqual(texts(sibling), ['sibling two']);

  const empty = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: 'a2', endAnchor: 'a2', nativeSessionId: 'native-2' });
  assert.equal(empty.coverage, 'exact');
  assert.deepEqual(empty.entries, []);

  const compacted = await readAttemptTranscript({ sessionPath: file, agentDir: dir, startAnchor: 'a2', endAnchor: 'a3', nativeSessionId: 'native-2' });
  assert.deepEqual(texts(compacted), ['after compaction']);
});

test('[O3-Q14/Q15] 断链、环、重复 ID、缺失 parent、窗口外 anchor 都不冒充 exact', async (t) => {
  const broken = await fixture([
    header('n'),
    entry('a', null, 'assistant', 'start'),
    entry('b', 'missing', 'assistant', 'orphan'),
    entry('c', 'b', 'assistant', 'child'),
  ]);
  t.after(() => rm(broken.dir, { recursive: true, force: true }));
  const missingParent = await readAttemptTranscript({ sessionPath: broken.file, agentDir: broken.dir, startAnchor: 'a', endAnchor: 'c' });
  assert.equal(missingParent.coverage, 'unavailable');

  const cycle = await fixture([
    header('n'),
    entry('a', 'b', 'assistant', 'A'),
    entry('b', 'a', 'assistant', 'B'),
    entry('x', null, 'user', 'start'),
  ]);
  t.after(() => rm(cycle.dir, { recursive: true, force: true }));
  const cyclic = await readAttemptTranscript({ sessionPath: cycle.file, agentDir: cycle.dir, startAnchor: 'x', endAnchor: 'b' });
  assert.equal(cyclic.coverage, 'unavailable');

  const duplicate = await fixture([
    header('n'),
    entry('a', null, 'assistant', 'one'),
    entry('a', null, 'assistant', 'two'),
  ]);
  t.after(() => rm(duplicate.dir, { recursive: true, force: true }));
  const dup = await readAttemptTranscript({ sessionPath: duplicate.file, agentDir: duplicate.dir, startAnchor: null, genesis: true, nativeSessionId: 'n' });
  assert.equal(dup.coverage, 'unavailable');

  const outside = await readAttemptTranscript({ sessionPath: duplicate.file, agentDir: duplicate.dir, startAnchor: 'missing', endAnchor: 'a' });
  assert.equal(outside.coverage, 'unavailable');
});

test('[O3-Q15] 超过 2MiB 的窗口自动回溯到 start/end，仍只保留有界记录', async (t) => {
  const records: unknown[] = [header('big')];
  const padding = 'x'.repeat(1024);
  for (let index = 0; index < 3000; index += 1) records.push(entry(`m${index}`, index === 0 ? null : `m${index - 1}`, 'user', `${index}:${padding}`));
  const { dir, file } = await fixture(records);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = await readAttemptTranscript({
    sessionPath: file, agentDir: dir, startAnchor: 'm0', endAnchor: 'm2999',
    nativeSessionId: 'big', limitRecords: 240,
  });
  assert.equal(page.coverage, 'exact');
  assert.equal(page.completeness, 'exact');
  assert.equal(page.entries.length, 240);
  assert.equal(page.truncated, true);
  assert.equal(page.hasOlder, true);
});

test('[O3-Q15/Q19] older 分页增长 records，到达 500/16MiB 上限后明确提示', async (t) => {
  const records: unknown[] = [header('older')];
  for (let index = 0; index < 600; index += 1) records.push(entry(`m${index}`, index === 0 ? null : `m${index - 1}`, 'user', `record ${index}`));
  const { dir, file } = await fixture(records);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reader = new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, startAnchor: 'm0', endAnchor: 'm599', nativeSessionId: 'older', limitRecords: 240 });
  const first = await reader.load();
  assert.equal(first.entries.length, 240);
  const second = await reader.loadOlder();
  assert.ok(second.entries.length > first.entries.length);
  const third = await reader.loadOlder();
  assert.equal(third.entries.length, 500);
  assert.equal(third.hasOlder, false);
  assert.ok(third.warnings.some((warning) => warning.includes('record safety limit')));
  const capped = await reader.loadOlder();
  assert.equal(capped.entries.length, 500);
  assert.equal(capped.hasOlder, false);
  assert.ok(capped.warnings.some((warning) => warning.includes('oldest reachable')));
});

test('[O3-Q15] 不完整 UTF-8/尾行不污染已提交记录', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o3-utf8-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  const valid = `${JSON.stringify(entry('u1', null, 'user', '完整记录'))}\n`;
  const partial = Buffer.from('{"type":"message","id":"u2","message":{"role":"user","content":"中');
  await writeFile(file, Buffer.concat([Buffer.from(valid), partial]));
  const page = await readAttemptTranscript({ sessionPath: file, agentDir: dir, sessionOnly: true });
  assert.equal(page.coverage, 'session-only');
  assert.deepEqual(texts(page), ['完整记录']);
  assert.ok(page.warnings.some((warning) => warning.includes('incomplete trailing')));
});

test('[O3-Q16] 同大小替换按 inode/mtime 指纹失效缓存', async (t) => {
  const records = [header('n'), entry('u1', null, 'user', 'first'), entry('u2', 'u1', 'user', 'same-size')];
  const { dir, file } = await fixture(records);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reader = new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, sessionOnly: true });
  const first = await reader.load();
  assert.deepEqual(texts(first), ['first', 'same-size']);
  const replaced = records.map((record) => JSON.stringify(record).includes('"first"') ? JSON.stringify({ ...(record as object), message: { role: 'user', content: 'other' } }) : JSON.stringify(record));
  await writeFile(file, replaced.join('\n') + '\n');
  const second = await reader.load();
  assert.deepEqual(texts(second), ['other', 'same-size']);
});

test('[O3-Q16] observation 文件按 ref/nonce/root/schema 校验后才可恢复', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o3-observation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  const attempt = path.join(dir, 'subagents', 'runs', 'run-1', 'attempts', 'attempt-1');
  await mkdir(sessions, { recursive: true });
  await mkdir(attempt, { recursive: true });
  const sessionPath = path.join(sessions, 'child.jsonl');
  await writeFile(sessionPath, '');
  const valid = {
    runId: 'run-1', attemptId: 'attempt-1', nonce: 'n', sessionPath, nativeSessionId: 'native',
    startAnchor: 's', endAnchor: 'e', coverage: 'exact',
  };
  await writeFile(path.join(attempt, 'observation.json'), JSON.stringify(valid));
  assert.equal(readObservationFile(dir, { runId: 'run-1', attemptId: 'attempt-1' }, 'n')?.sessionPath, realpathSync(sessionPath));
  assert.equal(readObservationFile(dir, { runId: 'run-1', attemptId: 'attempt-1' }, 'wrong'), undefined);
  assert.equal(readObservationFile(dir, { runId: 'run-2', attemptId: 'attempt-1' }, 'n'), undefined);

  await writeFile(path.join(attempt, 'observation.json'), JSON.stringify({ ...valid, startAnchor: null }));
  assert.equal(readObservationFile(dir, { runId: 'run-1', attemptId: 'attempt-1' }, 'n'), undefined, 'null start requires genesis proof');
  await writeFile(path.join(attempt, 'observation.json'), JSON.stringify({ ...valid, sessionPath: path.join(tmpdir(), 'outside.jsonl') }));
  assert.equal(readObservationFile(dir, { runId: 'run-1', attemptId: 'attempt-1' }, 'n'), undefined);
});
