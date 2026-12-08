import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommandJournal } from '../../src/runtime/command-journal.ts';

test('command journal keeps the last state per command id', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-journal-'));
  const file = path.join(root, 'commands.jsonl');
  const journal = new CommandJournal(file);
  journal.append({ commandId: 'c1', kind: 'steer', payload: 'hi', state: 'accepted', timestamp: 1 });
  journal.append({ commandId: 'c1', kind: 'steer', payload: 'hi', state: 'completed', result: 'queued', timestamp: 2 });
  journal.append({ commandId: 'c2', kind: 'cancel', payload: 'cancel', state: 'unknown', timestamp: 3 });
  const reopened = new CommandJournal(file);
  const records = reopened.load();
  assert.equal(records.get('c1')?.state, 'completed');
  assert.equal(records.get('c1')?.result, 'queued');
  assert.equal(records.get('c2')?.state, 'unknown');
  assert.equal((await stat(file)).mode & 0o077, 0);
  await rm(root, { recursive: true, force: true });
});

test('command journal rejects corrupt lines', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-journal-'));
  const file = path.join(root, 'commands.jsonl');
  await writeFile(file, '{"bad"\n');
  assert.throws(() => new CommandJournal(file).load(), /corrupt command/);
  await rm(root, { recursive: true, force: true });
});

test('reconciliation records accepted-only commands and is idempotent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-journal-'));
  const file = path.join(root, 'commands.jsonl');
  const journal = new CommandJournal(file);
  journal.append({ commandId: 'c1', kind: 'steer', payload: 'hi', state: 'accepted', timestamp: 1 });
  const record = journal.reconcile('c1', 'abandon', 'user', 'verified unknown');
  assert.equal(record.decision, 'abandon');
  assert.equal(journal.reconciliation('c1')?.confirmedBy, 'user');
  assert.deepEqual(journal.reconcile('c1', 'unknown', 'other', 'again'), record);
  journal.append({ commandId: 'c2', kind: 'steer', payload: 'hi', state: 'completed', result: 'queued', timestamp: 2 });
  assert.throws(() => journal.reconcile('c2', 'abandon', 'user', 'done'), /completed/);
  await rm(root, { recursive: true, force: true });
});

test('keeps accepting new commands after 300 historical requests', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-journal-'));
  const file = path.join(root, 'commands.jsonl');
  try {
    const journal = new CommandJournal(file);
    for (let index = 0; index < 350; index += 1) {
      journal.append({ commandId: `c${index}`, kind: 'steer', payload: 'hi', state: 'accepted', timestamp: index });
    }
    journal.append({ commandId: 'c351', kind: 'cancel', payload: 'cancel', state: 'accepted', timestamp: 351 });
    const records = new CommandJournal(file).load();
    assert.equal(records.size, 351);
    assert.equal(records.get('c351')?.state, 'accepted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('segmented journal keeps old command ids for dedup', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-journal-'));
  const file = path.join(root, 'commands.jsonl');
  try {
    const journal = new CommandJournal(file, { maxBytes: 600, maxSegments: 2 });
    for (let index = 0; index < 40; index += 1) {
      journal.append({ commandId: `c${index}`, kind: 'steer', payload: 'hi', state: 'accepted', timestamp: index });
    }
    const records = new CommandJournal(file).load();
    assert.equal(records.get('c0')?.state, 'accepted');
    assert.equal(records.get('c0')?.payload, 'hi');
    assert.equal(records.get('c39')?.state, 'accepted');
    assert.equal(existsSync(`${file}.1`), true);
    assert.equal(existsSync(`${file}.stubs.jsonl`), true);
    assert.equal(new CommandJournal(file, { maxBytes: 600, maxSegments: 2 }).get('c0')?.payload, 'hi');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
