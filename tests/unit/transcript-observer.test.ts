import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AttemptTranscriptReader, type TranscriptPage } from '../../src/observation/attempt-transcript.ts';
import { TranscriptObserver } from '../../src/observation/transcript-observer.ts';

function line(id: string, text: string, role = 'user') {
  return JSON.stringify({ type: 'message', id, parentId: null, timestamp: '2026-01-01T00:00:00Z', message: { role, content: text } });
}

async function fixture(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'observer-'));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  return { dir, file: path.join(sessions, 'child.jsonl') };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function page(live: TranscriptPage['live'] = 'live'): TranscriptPage {
  return { coverage: 'exact', live, entries: [{ kind: 'assistant', key: 'a', text: 'ok', complete: true }], warnings: [], truncated: false, revision: 1, sourceBytes: 1, completeness: 'exact', hasOlder: false };
}

test('[H6] observer coalesces source events into one page update', async (t) => {
  const { dir, file } = await fixture();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(file, line('a', 'one') + '\n');
  let notify: (() => void) | undefined;
  const pages: string[] = [];
  const observer = new TranscriptObserver({
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, sessionOnly: true }),
    subscribe: (listener) => { notify = listener; return () => { notify = undefined; }; },
    coalesceMs: 30,
    onPage: (page) => pages.push(page.entries.map((entry) => entry.kind === 'user' ? entry.text : '').join(',')),
  });
  await observer.start();
  await writeFile(file, [line('a', 'one'), line('b', 'two')].join('\n') + '\n');
  notify?.(); notify?.();
  await sleep(120);
  assert.deepEqual(pages, ['one,two']);
  observer.stop();
  assert.equal(notify, undefined);
});

test('[H6] gap forces catching-up and truncation is not reported as live success', async (t) => {
  const { dir, file } = await fixture();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(file, [line('a', 'one'), line('b', 'two')].join('\n') + '\n');
  const seen: Array<{ live: string; bytes: number }> = [];
  const observer = new TranscriptObserver({
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, sessionOnly: true }),
    onPage: (page) => seen.push({ live: page.live, bytes: page.sourceBytes }),
  });
  await observer.start();
  observer.markGap();
  await observer.flush();
  assert.equal(seen.at(-1)?.live, 'catching-up');
  await writeFile(file, line('c', 'three') + '\n');
  await observer.flush();
  assert.equal(seen.at(-1)?.live, 'catching-up');
  observer.stop();
});

test('[H6] stop drops late queued refreshes', async (t) => {
  const { dir, file } = await fixture();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(file, line('a', 'one') + '\n');
  let notify: (() => void) | undefined;
  let updates = 0;
  const observer = new TranscriptObserver({
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, sessionOnly: true }),
    subscribe: (listener) => { notify = listener; return () => {}; },
    coalesceMs: 20,
    onPage: () => { updates += 1; },
  });
  await observer.start();
  notify?.();
  observer.stop();
  await sleep(80);
  assert.equal(updates, 0);
});

test('[O3-Q19] observer 单 in-flight 串行读取并发 flush', async () => {
  const gate = Promise.withResolvers<void>();
  let active = 0;
  let maxActive = 0;
  let loads = 0;
  const reader = {
    load: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      loads += 1;
      await gate.promise;
      active -= 1;
      return page();
    },
    dispose: () => {},
  } as unknown as AttemptTranscriptReader;
  const observer = new TranscriptObserver({ reader, coalesceMs: 1000 });
  const started = observer.start();
  const first = observer.flush();
  const second = observer.flush();
  gate.resolve();
  await Promise.all([started, first, second]);
  assert.equal(maxActive, 1);
  assert.equal(loads, 3);
  observer.stop();
});

test('[O3-Q19] stop 后迟到读取不再回调 UI', async () => {
  const gate = Promise.withResolvers<void>();
  let pages = 0;
  const reader = {
    load: async () => {
      await gate.promise;
      return page();
    },
    dispose: () => {},
  } as unknown as AttemptTranscriptReader;
  const observer = new TranscriptObserver({ reader, onPage: () => { pages += 1; } });
  const started = observer.start();
  observer.stop();
  gate.resolve();
  await started;
  assert.equal(pages, 0);
});

test('[O3-Q17] gap 后强制 catching-up，并在下一次读取后清除', async () => {
  let live: TranscriptPage['live'] = 'live';
  const reader = {
    load: async (next?: TranscriptPage['live']) => {
      live = next ?? 'live';
      return page(live);
    },
    dispose: () => {},
  } as unknown as AttemptTranscriptReader;
  const observer = new TranscriptObserver({ reader, coalesceMs: 1000 });
  await observer.start();
  observer.markGap();
  await observer.flush();
  assert.equal(observer.current?.live, 'catching-up');
  await observer.flush();
  assert.equal(observer.current?.live, 'live');
  observer.stop();
});
