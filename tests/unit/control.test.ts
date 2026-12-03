import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createControlRuntime, type ControlExecutor } from '../../src/runtime/control.ts';
import { DurableJournal } from '../../src/runtime/journal.ts';

function executor(overrides: Partial<ControlExecutor> = {}): ControlExecutor {
  return {
    abort: async () => {},
    steer: async () => 'queued',
    ...overrides,
  };
}

test('spawn exposes a running snapshot', () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  const snapshot = runtime.inspect(handle.runId);
  assert.equal(snapshot?.state, 'running');
  assert.equal(snapshot?.attemptId, handle.attemptId);
  assert.equal(snapshot?.task, 'probe');
  runtime.dispose();
});

test('cancel is accepted, then delivered and terminal', async () => {
  const runtime = createControlRuntime();
  const abort = Promise.withResolvers<void>();
  const handle = runtime.spawn({ task: 'probe', executor: executor({ abort: () => abort.promise }) });
  const events: any[] = [];
  runtime.subscribe((event) => events.push(event));

  const receipt = await runtime.cancel(handle, 'cancel-1');
  assert.equal(receipt.state, 'accepted');
  assert.equal(runtime.inspect(handle.runId)?.state, 'cancelling');

  abort.resolve();
  const terminal = await runtime.waitForTerminal(handle);
  assert.equal(terminal.state, 'cancelled');
  assert.equal(receipt.state, 'delivered');
  assert.ok(events.some((event) => event.type === 'control' && event.receipt?.commandId === 'cancel-1'));
  assert.ok(events.some((event) => event.type === 'terminal'));
  runtime.dispose();
});

test('duplicate cancel id is idempotent and terminal cancel is rejected', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  const first = await runtime.cancel(handle, 'cancel-1');
  await runtime.waitForTerminal(handle);
  const duplicate = await runtime.cancel(handle, 'cancel-1');
  assert.equal(duplicate, first);
  assert.equal(duplicate.state, 'delivered');

  const rejected = await runtime.cancel(handle, 'cancel-2');
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.reason, 'run_terminal');
  runtime.dispose();
});

test('stale attempt and command-id conflict are rejected', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  const stale = await runtime.cancel({ ...handle, attemptId: 'stale' }, 'cancel-1');
  assert.equal(stale.reason, 'unknown_run_or_stale_attempt');

  await runtime.cancel(handle, 'shared');
  const conflict = await runtime.steer(handle, 'shared', 'hello');
  assert.equal(conflict.state, 'rejected');
  assert.equal(conflict.reason, 'command_id_conflict');
  runtime.dispose();
});

test('steer queues, then delivered, with idempotency and payload conflict', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor({ steer: async () => 'queued' }) });
  const control: any[] = [];
  runtime.subscribe((event) => {
    if (event.type === 'control' && event.receipt?.commandId === 'steer-1') control.push(event.receipt.state);
  });

  const receipt = await runtime.steer(handle, 'steer-1', 'P0_STEER_MESSAGE');
  assert.equal(receipt.state, 'queued');
  const duplicate = await runtime.steer(handle, 'steer-1', 'P0_STEER_MESSAGE');
  assert.equal(duplicate, receipt);
  const conflict = await runtime.steer(handle, 'steer-1', 'different');
  assert.equal(conflict.reason, 'command_id_conflict');

  runtime.noteSteerDelivered(handle, 'steer-1');
  assert.equal(receipt.state, 'delivered');
  assert.deepEqual(control, ['accepted', 'queued', 'delivered']);
  runtime.dispose();
});

test('steer after terminal is rejected', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  await runtime.cancel(handle, 'cancel-1');
  await runtime.waitForTerminal(handle);
  const receipt = await runtime.steer(handle, 'steer-1', 'hello');
  assert.equal(receipt.state, 'rejected');
  assert.equal(receipt.reason, 'run_not_running');
  runtime.dispose();
});

test('[T14] abort failure becomes unknown and interrupted', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({
    task: 'probe',
    executor: executor({ abort: async () => { throw new Error('abort failed'); } }),
  });
  const receipt = await runtime.cancel(handle, 'cancel-1');
  const terminal = await runtime.waitForTerminal(handle);
  assert.equal(terminal.state, 'interrupted');
  assert.equal(receipt.state, 'unknown');
  assert.equal(receipt.reason, 'abort failed');
  runtime.dispose();
});

test('complete marks success and emits terminal', async () => {
  const runtime = createControlRuntime();
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  const terminal = runtime.complete(handle, 'succeeded');
  assert.equal(terminal.state, 'succeeded');
  assert.equal((await runtime.waitForTerminal(handle)).state, 'succeeded');
  runtime.dispose();
});

test('[T14] complete succeeds is rejected while cancelling', async () => {
  const runtime = createControlRuntime();
  const abort = Promise.withResolvers<void>();
  const handle = runtime.spawn({ task: 'probe', executor: executor({ abort: () => abort.promise }) });
  await runtime.cancel(handle, 'cancel-1');
  assert.throws(() => runtime.complete(handle, 'succeeded'), /cancelling/);
  abort.resolve();
  await runtime.waitForTerminal(handle);
  runtime.dispose();
});

test('a throwing subscriber does not block later subscribers', async () => {
  const runtime = createControlRuntime();
  let good = 0;
  runtime.subscribe(() => { throw new Error('bad subscriber'); });
  runtime.subscribe(() => { good += 1; });
  const handle = runtime.spawn({ task: 'probe', executor: executor() });
  assert.ok(good >= 1);
  await runtime.cancel(handle, 'cancel-1');
  await runtime.waitForTerminal(handle);
  assert.ok(good >= 2);
  runtime.dispose();
});

test('durable journal restores terminal state and receipts after restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'control-journal-'));
  const journal = new DurableJournal(root);
  const first = createControlRuntime({ journal });
  const handle = first.spawn({ task: 'durable', executor: executor() });
  const steer = await first.steer(handle, 'steer-1', 'hello');
  assert.equal(steer.state, 'queued');
  await first.cancel(handle, 'cancel-1');
  await first.waitForTerminal(handle);
  first.dispose();

  const second = createControlRuntime({ journal });
  const restored = second.restore(handle);
  assert.equal(restored.state, 'cancelled');
  assert.equal(second.inspect(handle.runId)?.revision, restored.revision);
  const duplicate = await second.cancel(handle, 'cancel-1');
  assert.equal(duplicate.state, 'delivered');
  const rejected = await second.cancel(handle, 'cancel-2');
  assert.equal(rejected.reason, 'run_terminal');
  const steerReceipt = await second.steer(handle, 'steer-2', 'again');
  assert.equal(steerReceipt.reason, 'run_not_running');
  second.dispose();
  await rm(root, { recursive: true, force: true });
});


test('rebindExecutor routes subsequent control to the new controller', async () => {
  const runtime = createControlRuntime();
  let oldCalls = 0;
  let newCalls = 0;
  const handle = runtime.spawn({ task: 'rebind', executor: executor({ abort: async () => { oldCalls += 1; } }) });
  runtime.rebindExecutor(handle, executor({ abort: async () => { newCalls += 1; } }));
  await runtime.cancel(handle, 'cancel-1');
  await runtime.waitForTerminal(handle);
  assert.equal(oldCalls, 0);
  assert.equal(newCalls, 1);
  runtime.dispose();
});
