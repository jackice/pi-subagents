import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventJournal } from '../../src/runtime/event-journal.ts';

test('event journal persists, replays after a sequence and keeps private files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'event-journal-'));
  const file = path.join(root, 'events.jsonl');
  const journal = new EventJournal(file);
  for (let sequence = 1; sequence <= 3; sequence++) {
    journal.append({ runId: 'r', attemptId: 'a', sequence, event: { type: 'tool', sequence } });
  }
  const reopened = new EventJournal(file);
  assert.deepEqual(reopened.load(1).map((event) => event.sequence), [2, 3]);
  assert.equal(reopened.lastSequence(), 3);
  assert.equal((await stat(file)).mode & 0o077, 0);
  await rm(root, { recursive: true, force: true });
});

test('event journal trims the file when it exceeds the byte budget', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'event-journal-'));
  const file = path.join(root, 'events.jsonl');
  const journal = new EventJournal(file, { maxBytes: 200 });
  for (let sequence = 1; sequence <= 20; sequence++) {
    journal.append({ runId: 'r', attemptId: 'a', sequence, event: { type: 'tool', payload: 'x'.repeat(40) } });
  }
  const events = journal.load();
  assert.ok(events.length < 20);
  assert.equal(events.at(-1)?.sequence, 20);
  await rm(root, { recursive: true, force: true });
});

test('event journal rejects corrupt lines', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'event-journal-'));
  const file = path.join(root, 'events.jsonl');
  await writeFile(file, '{"bad"\n');
  const journal = new EventJournal(file);
  assert.throws(() => journal.load(), /corrupt event/);
  await rm(root, { recursive: true, force: true });
});
