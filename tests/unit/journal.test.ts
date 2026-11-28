import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DurableJournal, JournalError } from '../../src/runtime/journal.ts';
import type { RunSnapshot } from '../../src/runtime/control.ts';

function snapshot(): RunSnapshot {
  return {
    runId: randomUUID(),
    attemptId: randomUUID(),
    task: 'journal probe',
    state: 'running',
    revision: 1,
    startedAt: Date.now(),
  };
}

test('journal persists snapshots and append-only command receipts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-'));
  const journal = new DurableJournal(root);
  const snap = snapshot();
  journal.createRun(snap);

  const accepted = { commandId: 'steer-1', state: 'accepted' as const, timestamp: Date.now() };
  const delivered = { ...accepted, state: 'delivered' as const };
  journal.appendCommand({
    runId: snap.runId,
    attemptId: snap.attemptId,
    commandId: 'steer-1',
    kind: 'steer',
    payload: 'P0_STEER_MESSAGE',
    receipt: accepted,
  });
  journal.appendCommand({
    runId: snap.runId,
    attemptId: snap.attemptId,
    commandId: 'steer-1',
    kind: 'steer',
    payload: 'P0_STEER_MESSAGE',
    receipt: delivered,
  });
  journal.saveSnapshot({ ...snap, revision: 2 });

  const loaded = journal.load(snap);
  assert.equal(loaded.snapshot.revision, 2);
  assert.equal(loaded.commands.length, 2);
  assert.deepEqual(journal.readReceipt(snap, 'steer-1'), delivered);

  const stateFile = path.join(root, 'runs', snap.runId, 'attempts', snap.attemptId, 'state.json');
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).revision, 2);
  const controlsFile = path.join(root, 'runs', snap.runId, 'attempts', snap.attemptId, 'controls.jsonl');
  assert.equal((await readFile(controlsFile, 'utf8')).trim().split('\n').length, 2);
  await rm(root, { recursive: true, force: true });
});

test('journal rejects an invalid run id and a symlink root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-'));
  const journal = new DurableJournal(root);
  const snap = snapshot();
  assert.throws(() => journal.createRun({ ...snap, runId: 'not-a-uuid' }), /invalid runId/);

  const link = path.join(root, 'link');
  await symlink(path.join(root, 'target'), link);
  assert.throws(() => new DurableJournal(link), (error) => error instanceof JournalError && error.code === 'UNSAFE_PATH');
  await rm(root, { recursive: true, force: true });
});

test('journal reports corrupt controls instead of replaying them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-'));
  const journal = new DurableJournal(root);
  const snap = snapshot();
  journal.createRun(snap);
  const controlsFile = path.join(root, 'runs', snap.runId, 'attempts', snap.attemptId, 'controls.jsonl');
  await writeFile(controlsFile, '{"broken"\n');
  assert.throws(() => journal.load(snap), /corrupt controls/);
  await rm(root, { recursive: true, force: true });
});

test('journal files are private', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-'));
  const journal = new DurableJournal(root);
  const snap = snapshot();
  journal.createRun(snap);
  const stateFile = path.join(root, 'runs', snap.runId, 'attempts', snap.attemptId, 'state.json');
  assert.equal((await stat(stateFile)).mode & 0o077, 0);
  await rm(root, { recursive: true, force: true });
});
