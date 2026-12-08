import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const eventJournal = pathToFileURL(path.resolve('src/runtime/event-journal.ts')).href;
const commandJournal = pathToFileURL(path.resolve('src/runtime/command-journal.ts')).href;

const script = `
const [order, root, eventUrl, commandUrl] = process.argv.slice(1);
const modules = ['event', 'command'];
const sequence = order === 'ab' ? modules : [...modules].reverse();
for (const name of sequence) await import(name === 'event' ? eventUrl : commandUrl);
const { EventJournal } = await import(eventUrl);
const { CommandJournal } = await import(commandUrl);
const events = new EventJournal(root + '/events.jsonl', { maxBytes: 180, maxSegments: 2 });
for (let i = 1; i <= 8; i += 1) events.append({ runId: 'r', attemptId: 'a', sequence: i, event: { i } });
const commands = new CommandJournal(root + '/commands.jsonl');
commands.append({ commandId: 'c1', kind: 'cancel', payload: '', state: 'accepted', timestamp: 1 });
console.log(JSON.stringify({ seq: events.load().map((event) => event.sequence), command: commands.get('c1')?.state }));
`;

test('[H5-02] module load order does not change journal behavior or durable state', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'load-order-'));
  try {
    const run = (order: string) => execFileSync(process.execPath, ['--input-type=module', '-e', script, order, root, eventJournal, commandJournal], { encoding: 'utf8' }).trim();
    const ab = run('ab');
    const ba = run('ba');
    assert.equal(ba, ab);
    const parsed = JSON.parse(ab) as { seq: number[]; command: string };
    assert.deepEqual(parsed.seq, [...parsed.seq].sort((a, b) => a - b));
    assert.equal(parsed.seq.at(-1), 8);
    assert.equal(parsed.command, 'accepted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
