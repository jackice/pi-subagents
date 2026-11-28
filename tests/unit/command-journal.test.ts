import assert from 'node:assert/strict';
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
