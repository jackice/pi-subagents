import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommandJournal } from '../../src/runtime/command-journal.ts';
import { createCommandOnce } from '../../src/runtime/command-once.ts';

test('in-flight command id rejects a different kind or payload', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-once-'));
  try {
    const once = createCommandOnce(new CommandJournal(path.join(root, 'commands.jsonl')));
    const { promise, resolve } = Promise.withResolvers<string>();
    const first = once('c1', 'steer', 'hello', () => promise);
    await assert.rejects(() => once('c1', 'cancel', '', async () => 'cancelled'), /conflict/);
    await assert.rejects(() => once('c1', 'steer', 'other', async () => 'queued'), /conflict/);
    resolve('queued');
    assert.equal(await first, 'queued');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
