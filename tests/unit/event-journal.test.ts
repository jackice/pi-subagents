import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

test('event journal rotates segments when it exceeds the byte budget', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'event-journal-'));
  const file = path.join(root, 'events.jsonl');
  const journal = new EventJournal(file, { maxBytes: 200, maxSegments: 2 });
  for (let sequence = 1; sequence <= 20; sequence++) {
    journal.append({ runId: 'r', attemptId: 'a', sequence, event: { type: 'tool', payload: 'x'.repeat(40) } });
  }
  const events = journal.load();
  assert.equal(events.at(-1)?.sequence, 20);
  assert.deepEqual(events.map((event) => event.sequence), events.map((event) => event.sequence).sort((a, b) => a - b));
  assert.equal(existsSync(`${file}.1`), true);
  assert.equal(existsSync(`${file}.2`), true);
  assert.equal(existsSync(`${file}.3`), false);
  assert.equal(new EventJournal(file, { maxBytes: 200, maxSegments: 2 }).load(15).at(-1)?.sequence, 20);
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
