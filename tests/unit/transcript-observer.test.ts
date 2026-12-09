import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AttemptTranscriptReader } from '../../src/observation/attempt-transcript.ts';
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

test('[H6] observer coalesces source events into one page update', async (t) => {
  const { dir, file } = await fixture();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(file, line('a', 'one') + '\n');
  let notify: (() => void) | undefined;
  const pages: string[] = [];
  const observer = new TranscriptObserver({
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir }),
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
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir }),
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
    reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir }),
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
